/**
 * CLI job runner — used by GitHub Actions (.github/workflows/ingest.yml) and locally:
 *   npm run job -- news market_quotes
 *   npm run job -- all
 *   npm run job -- --cron "17 *\/3 * * *"   (every job scheduled on that cron — used by the workflow)
 * Requires DATABASE_URL in production (Supabase); falls back to the local PGlite database.
 */
import { JOBS, runJob, type JobId } from "../src/lib/server/jobs/runner";
import { pub } from "../src/lib/server/db";

async function main() {
  const args = process.argv.slice(2);
  const ci = args.indexOf("--cron");
  const ids = (
    ci >= 0
      ? (Object.keys(JOBS) as JobId[]).filter((id) => JOBS[id].cron === args[ci + 1]?.trim())
      : args.includes("all")
        ? Object.keys(JOBS)
        : args
  ) as JobId[];
  if (ci >= 0 && !ids.length) {
    console.error(`Aucune tâche n'est planifiée sur « ${args[ci + 1]} » (vérifier la cohérence entre JOBS et le workflow).`);
    process.exit(2);
  }
  if (!ids.length || ids.some((id) => !(id in JOBS))) {
    console.error(`Usage: npm run job -- <${Object.keys(JOBS).join("|")}|all>`);
    process.exit(2);
  }
  let failed = 0;
  for (const id of ids) {
    const t = Date.now();
    const r = await runJob(id, "schedule");
    console.log(`[${id}] ${r.status} in ${((Date.now() - t) / 1000).toFixed(1)}s — items=${r.items ?? 0} rejected=${r.rejected ?? 0} ${r.message ?? ""}`);
    if (r.status === "error") failed++;
  }
  await (await pub()).close();
  process.exit(failed ? 1 : 0);
}
void main();
