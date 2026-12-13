/**
 * Builds the public-data snapshot used by ephemeral deployments (Vercel without DATABASE_URL):
 * runs the public ingestion jobs against a fresh PGlite database, then writes seed/pg.tar.gz.
 * Only public, sourced data is included (quotes, macro series, news, SEC and European issuer directories, screener universe);
 * no user account or private table is populated. Each value keeps its real source date.
 * A failed source is simply missing from the snapshot (pages then show « Donnée indisponible »).
 *   npm run snapshot
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const JOBS = ["sec_directory", "eu_directory", "market_quotes", "macro", "news", "screener", "daily_brief", "data_quality"] as const;

// The European registry is slow: each build advances the issuer directory for a few minutes, the daily job finishes it.
process.env.MONA_EU_DIRECTORY_BUDGET_MIN ??= "4";

async function main() {
  if (process.env.DATABASE_URL || process.env.POSTGRES_URL) {
    // Persistent database (Supabase): apply the schema and load public data directly, so the first visitor
    // after a deployment never waits for ingestion. Job locks prevent overlap with a refresh already running.
    const { runJob } = await import("../src/lib/server/jobs/runner");
    const { pub, migrate } = await import("../src/lib/server/db");
    const db = await pub();
    await migrate(db);
    let ok = 0;
    for (const id of JOBS) {
      const t = Date.now();
      const r = await runJob(id, "schedule").catch((e: unknown) => ({ status: "error", message: String(e), items: 0 }));
      console.log(`seed [${id}] ${r.status} in ${((Date.now() - t) / 1000).toFixed(1)}s — items=${r.items ?? 0} ${r.message ?? ""}`);
      if (r.status === "ok") ok++;
    }
    await db.close();
    console.log(`seed: ${ok}/${JOBS.length} tâches réussies sur la base persistante.`);
    return;
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "mona-snapshot-"));
  process.env.MONA_DATA_DIR = work;
  process.env.MONA_SCHEDULER = "off";
  delete process.env.MONA_DB;
  const { runJob } = await import("../src/lib/server/jobs/runner");
  const { pub, snapshotPath } = await import("../src/lib/server/db");
  let ok = 0;
  for (const id of JOBS) {
    const t = Date.now();
    const r = await runJob(id, "schedule").catch((e: unknown) => ({ status: "error", message: String(e), items: 0 }));
    console.log(`snapshot [${id}] ${r.status} in ${((Date.now() - t) / 1000).toFixed(1)}s — items=${r.items ?? 0} ${r.message ?? ""}`);
    if (r.status === "ok") ok++;
  }
  const db = await pub();
  await db.query("vacuum");
  const blob = await db.dump!();
  await db.close();
  const out = snapshotPath();
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, Buffer.from(await blob.arrayBuffer()));
  fs.rmSync(work, { recursive: true, force: true });
  console.log(`snapshot: ${ok}/${JOBS.length} tâches réussies → ${out} (${(fs.statSync(out).size / 1e6).toFixed(1)} Mo)`);
}
main().then(
  () => process.exit(0),
  (e) => {
    console.error("snapshot: échec —", e);
    process.exit(0); // never block the deployment: the site still works with on-demand refresh
  },
);
