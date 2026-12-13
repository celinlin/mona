import "server-only";
import fs from "node:fs";
import path from "node:path";

/**
 * Single PostgreSQL access layer.
 *  - Production: Supabase Postgres through DATABASE_URL (postgres.js, transaction-pooler compatible).
 *  - Local / tests / zero-config: PGlite (Postgres compiled to WASM) persisted in MONA_DATA_DIR/pg,
 *    or in memory when MONA_DB=memory.
 * Both run the same SQL and the same Row Level Security policies.
 *
 * Rules:
 *  - `q()` / `one()` / `pub()`: shared public data and ingestion (service privileges). Never use them
 *    for private tables in request handlers — use `asUser()`.
 *  - `asUser(uid, fn)`: runs fn in a transaction as role `authenticated` with the verified user id in
 *    request.jwt.claims, so RLS policies (user_id = auth.uid()) are enforced by the database itself.
 */
export type Row = Record<string, unknown>;
export interface Q {
  query<T = Row>(text: string, params?: unknown[]): Promise<T[]>;
}
export interface Db extends Q {
  tx<T>(fn: (q: Q) => Promise<T>): Promise<T>;
  kind: "pglite" | "postgres";
  close(): Promise<void>;
  /** PGlite only: gzip tarball of the data directory (used to build the public snapshot). */
  dump?: () => Promise<Blob>;
}

export const dataRoot = () => process.env.MONA_DATA_DIR ?? path.join(process.cwd(), "data");
export function dataDir(...parts: string[]) {
  const p = path.join(dataRoot(), ...parts);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  return p;
}
export const nowIso = () => new Date().toISOString();

/**
 * Postgres connection string: DATABASE_URL, or POSTGRES_URL as created by the Vercel ↔ Supabase integration.
 * Only `sslmode` is kept from the query string (the integration adds provider-specific parameters that
 * PostgreSQL would reject as unknown startup options).
 */
export function databaseUrl(): string | undefined {
  const raw = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!raw) return undefined;
  try {
    const u = new URL(raw);
    const ssl = u.searchParams.get("sslmode");
    u.search = "";
    if (ssl) u.searchParams.set("sslmode", ssl);
    return u.toString();
  } catch {
    return raw;
  }
}

// ISO strings for timestamps, plain strings for dates, numbers for int8/numeric.
const TS = (v: string) => {
  const s = v.includes(" ") && !v.includes("T") ? v.replace(" ", "T") : v;
  const norm = s.replace(/([+-]\d\d)$/, "$1:00");
  const d = new Date(norm);
  return Number.isNaN(d.getTime()) ? v : d.toISOString();
};
const PARSERS: Record<number, (v: string) => unknown> = {
  1184: TS, // timestamptz
  1114: (v) => TS(v + "Z"), // timestamp
  1082: (v) => v, // date
  20: (v) => Number(v), // int8 (count)
  1700: (v) => Number(v), // numeric
};

async function openPglite(): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const memory = process.env.MONA_DB === "memory";
  let dir: string | undefined;
  let loadDataDir: Blob | undefined;
  if (!memory) {
    dir = path.join(dataRoot(), "pg");
    fs.mkdirSync(dir, { recursive: true });
    // Fresh instance: start from the public-data snapshot built at deploy time (scripts/snapshot.ts), if present.
    const seed = snapshotPath();
    if (!fs.existsSync(path.join(dir, "PG_VERSION")) && fs.existsSync(seed)) loadDataDir = new Blob([fs.readFileSync(seed)]);
  }
  const pg = new PGlite(dir, { parsers: PARSERS, ...(loadDataDir ? { loadDataDir } : {}) });
  await pg.waitReady;
  // parsers must be passed per query: the constructor option is not applied to timestamptz in this PGlite version
  const wrap = (x: { query: <T>(t: string, p?: unknown[], o?: unknown) => Promise<{ rows: T[] }> }): Q => ({
    query: async <T>(text: string, params: unknown[] = []) => (await x.query<T>(text, params, { parsers: PARSERS })).rows,
  });
  const base = wrap(pg as never);
  return {
    kind: "pglite",
    query: base.query,
    tx: (fn) => pg.transaction((t) => fn(wrap(t as never))),
    close: () => pg.close(),
    dump: async () => (await pg.dumpDataDir("gzip")) as Blob,
  };
}

/** Public-data snapshot shipped with ephemeral deployments (never contains user data). */
export const snapshotPath = () => process.env.MONA_SNAPSHOT ?? path.join(process.cwd(), "seed", "pg.tar.gz");

async function openPostgres(url: string): Promise<Db> {
  const postgres = (await import("postgres")).default;
  const types = Object.fromEntries(
    Object.entries(PARSERS).map(([oid, parse]) => [`t${oid}`, { to: Number(oid), from: [Number(oid)], serialize: (x: unknown) => String(x), parse }]),
  );
  // The app passes JSON already serialized ($n::jsonb with JSON.stringify), as PGlite expects. postgres.js would
  // stringify it a second time and store a JSON *string*; keep strings as-is, serialize only real objects.
  const json = { to: 3802, from: [114, 3802], serialize: (x: unknown) => (typeof x === "string" ? x : JSON.stringify(x)), parse: (x: string) => JSON.parse(x) };
  Object.assign(types, { json });
  const sql = postgres(url, {
    prepare: false,
    max: Number(process.env.MONA_DB_POOL ?? 4),
    idle_timeout: 20,
    connect_timeout: 15,
    types: types as never,
    onnotice: () => undefined,
  });
  type Unsafe = { unsafe: (text: string, params?: unknown[]) => Promise<unknown> };
  const run = async <T>(s: Unsafe, text: string, params: unknown[] = []) => (await s.unsafe(text, params)) as T[];
  return {
    kind: "postgres",
    query: (text, params) => run(sql as unknown as Unsafe, text, params),
    tx: <T>(fn: (q: Q) => Promise<T>) =>
      sql.begin((t) => fn({ query: <R>(text: string, params?: unknown[]) => run<R>(t as unknown as Unsafe, text, params) })) as unknown as Promise<T>,
    close: () => sql.end(),
  };
}

declare global {
   
  var __monaDb: Promise<Db> | undefined;
}

async function open(): Promise<Db> {
  const url = databaseUrl();
  const db = url ? await openPostgres(url) : await openPglite();
  // Vercel + Supabase: the schema is applied by the first instance that starts (serialized by an advisory lock).
  if (db.kind === "pglite" || process.env.MONA_AUTO_MIGRATE === "1" || process.env.VERCEL) await migrate(db);
  return db;
}

export function pub(): Promise<Db> {
  if (!globalThis.__monaDb)
    globalThis.__monaDb = open().catch((e) => {
      globalThis.__monaDb = undefined;
      throw e;
    });
  return globalThis.__monaDb;
}

/** Service connection shorthands (public data / ingestion only). */
export async function q<T = Row>(text: string, params?: unknown[]) {
  return (await pub()).query<T>(text, params);
}
export async function one<T = Row>(text: string, params?: unknown[]) {
  return (await q<T>(text, params))[0] as T | undefined;
}
export async function tx<T>(fn: (q: Q) => Promise<T>) {
  return (await pub()).tx(fn);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: string) => UUID.test(s);

/** Private data access: RLS-enforced transaction for one verified user. */
export async function asUser<T>(userId: string, fn: (q: Q) => Promise<T>): Promise<T> {
  if (!UUID.test(userId)) throw new Error("Identifiant utilisateur invalide");
  const db = await pub();
  return db.tx(async (t) => {
    await t.query("set local role authenticated");
    await t.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: userId, role: "authenticated" })]);
    return fn(t);
  });
}

/** Applies supabase/migrations/*.sql in order (tracked in mona_migrations). */
export async function migrate(db: Db) {
  const dir = path.join(process.cwd(), "supabase", "migrations");
  await db.query("create table if not exists mona_migrations (name text primary key, applied_at timestamptz not null default now())");
  const done = new Set((await db.query<{ name: string }>("select name from mona_migrations")).map((r) => r.name));
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort() : [];
  for (const f of files) {
    if (done.has(f)) continue;
    const script = fs.readFileSync(path.join(dir, f), "utf8");
    await db.tx(async (t) => {
      // concurrent instances: one applies the file, the others wait then skip it
      await t.query("select pg_advisory_xact_lock(712004)");
      if ((await t.query("select 1 from mona_migrations where name = $1", [f])).length) return;
      for (const stmt of splitSql(script)) await t.query(stmt);
      await t.query("insert into mona_migrations (name) values ($1)", [f]);
    });
  }
}

/** Splits a SQL script on top-level semicolons (aware of comments, quotes and $$ blocks). */
export function splitSql(script: string): string[] {
  const out: string[] = [];
  let cur = "";
  let i = 0;
  let dollar: string | null = null;
  let quote = false;
  while (i < script.length) {
    const c = script[i];
    if (!dollar && !quote && c === "-" && script[i + 1] === "-") {
      const nl = script.indexOf("\n", i);
      i = nl === -1 ? script.length : nl + 1;
      continue;
    }
    if (!quote && c === "$") {
      const m = script.slice(i).match(/^\$[a-zA-Z_]*\$/);
      if (m) {
        if (dollar === null) dollar = m[0];
        else if (dollar === m[0]) dollar = null;
        cur += m[0];
        i += m[0].length;
        continue;
      }
    }
    if (!dollar && c === "'") quote = !quote;
    if (!dollar && !quote && c === ";") {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
      i++;
      continue;
    }
    cur += c;
    i++;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** "$n,$n+1,…" for IN lists. */
export const placeholders = (n: number, start = 1) => Array.from({ length: n }, (_, k) => `$${k + start}`).join(",");
