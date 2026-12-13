import "server-only";
import { one } from "../db";
import { lastSuccess, runJob, type JobId } from "./runner";

/**
 * Public preview without Supabase (Vercel + embedded PGlite in /tmp): there is no persistent database and no
 * scheduler, so each server instance refreshes its own copy on demand. Every value keeps its real source date;
 * nothing is invented while data is missing (pages show « Donnée indisponible »).
 * Disabled as soon as DATABASE_URL is configured (production uses GitHub Actions).
 */
export const ephemeralInstance = () => !!process.env.VERCEL && !process.env.DATABASE_URL;

const MAX_AGE_H: Partial<Record<JobId, number>> = { market_quotes: 3, macro: 12, news: 3, sec_directory: 24 * 7 };
let inflight: Promise<void> | null = null;

async function stale(job: JobId) {
  const at = await lastSuccess(job);
  return !at || Date.now() - Date.parse(at) > MAX_AGE_H[job]! * 3600e3;
}

export async function hasAnyData() {
  const r = await one<{ n: number }>("select (select count(*) from market_quotes) + (select count(*) from news_stories) n");
  return (r?.n ?? 0) > 0;
}

/** Refreshes stale public datasets once per instance at a time (job locks prevent duplicate runs). */
export function refreshEphemeral(): Promise<void> {
  if (!ephemeralInstance()) return Promise.resolve();
  inflight ??= (async () => {
    try {
      const jobs = (Object.keys(MAX_AGE_H) as JobId[]);
      const todo: JobId[] = [];
      for (const j of jobs) if (await stale(j)) todo.push(j);
      await Promise.all(todo.map((j) => runJob(j, "schedule").catch(() => undefined)));
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}
