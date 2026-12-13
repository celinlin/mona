// Self-hosts the DuckDB-WASM engine for the Analytics workspace (no CDN at runtime).
//  1. copies the wasm + worker bundles from node_modules/@duckdb/duckdb-wasm/dist → public/duckdb/
//  2. downloads the signed `parquet` and `json` extensions ONCE, at install time, into
//     public/duckdb/extensions/<core version>/<platform>/ — the browser then loads them from our own origin.
// Run via the "postinstall" hook: node scripts/copy-duckdb.mjs
// Env: DUCKDB_SKIP_EXTENSIONS=1 to skip step 2 (offline installs; Parquet/JSON import then shows a clear error).
import { copyFileSync, existsSync, mkdirSync, statSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = path.join(root, "node_modules", "@duckdb", "duckdb-wasm", "dist");
const dest = path.join(root, "public", "duckdb");

// MVP = baseline wasm; EH = wasm exceptions (all evergreen browsers).
// The COI (multithreaded) bundle needs cross-origin isolation headers, which the app does not set.
const FILES = ["duckdb-mvp.wasm", "duckdb-eh.wasm", "duckdb-browser-mvp.worker.js", "duckdb-browser-eh.worker.js"];
const EXTENSIONS = ["parquet", "json"];
const PLATFORMS = ["wasm_eh", "wasm_mvp"];

if (!existsSync(src)) {
  console.warn("[copy-duckdb] @duckdb/duckdb-wasm not installed — skipping (Analytics will be unavailable).");
  process.exit(0);
}
mkdirSync(dest, { recursive: true });
let pkgVersion = "unknown";
try { pkgVersion = JSON.parse(readFileSync(path.join(src, "..", "package.json"), "utf8")).version; } catch {}
for (const f of FILES) {
  const from = path.join(src, f);
  const to = path.join(dest, f);
  if (!existsSync(from)) { console.error(`[copy-duckdb] missing ${f} in ${src}`); process.exit(1); }
  if (existsSync(to) && statSync(to).size === statSync(from).size && statSync(to).mtimeMs >= statSync(from).mtimeMs) continue;
  copyFileSync(from, to);
}

// DuckDB core version embedded in the wasm (extensions are versioned by core, not by npm package).
function coreVersion() {
  if (process.env.DUCKDB_CORE_VERSION) return process.env.DUCKDB_CORE_VERSION;
  const bin = readFileSync(path.join(src, "duckdb-eh.wasm")).toString("latin1");
  const found = [...new Set(bin.match(/v1\.\d+\.\d+/g) ?? [])];
  const cmp = (a, b) => { const x = a.slice(1).split(".").map(Number), y = b.slice(1).split(".").map(Number); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; };
  return found.sort(cmp).pop() ?? null;
}

async function download(url, to) {
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    writeFileSync(to, Buffer.from(await res.arrayBuffer()));
  } catch (e) {
    // Node's fetch ignores HTTPS_PROXY: fall back to curl when available
    try { execFileSync("curl", ["-sSfL", "--max-time", "120", "-o", to, url], { stdio: "pipe" }); }
    catch { throw new Error(`${e instanceof Error ? e.message : e}`); }
  }
}

const core = coreVersion();
let extNote = "extensions skipped";
if (process.env.DUCKDB_SKIP_EXTENSIONS !== "1" && core) {
  let ok = 0, failed = 0;
  for (const p of PLATFORMS) {
    const dir = path.join(dest, "extensions", core, p);
    mkdirSync(dir, { recursive: true });
    for (const e of EXTENSIONS) {
      const file = `${e}.duckdb_extension.wasm`;
      const to = path.join(dir, file);
      if (existsSync(to) && statSync(to).size > 100_000) { ok++; continue; }
      try {
        await download(`https://extensions.duckdb.org/${core}/${p}/${file}`, to);
        ok++;
      } catch (err) {
        failed++;
        console.warn(`[copy-duckdb] could not download ${core}/${p}/${file}: ${err.message}`);
      }
    }
  }
  extNote = `extensions ${EXTENSIONS.join("+")} for ${core}: ${ok} ok${failed ? `, ${failed} failed (Parquet/JSON import unavailable until re-run)` : ""}`;
}
writeFileSync(path.join(dest, "VERSION"), `${pkgVersion}\n${core ?? "?"}\n`);
console.log(`[copy-duckdb] DuckDB-WASM ${pkgVersion} (core ${core}) → public/duckdb/ · ${extNote}`);
