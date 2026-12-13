import "server-only";
import { databaseUrl, one } from "../db";
import { lastSuccess, runJob, type JobId } from "./runner";

/**
 * Refresh on visit (Vercel). Serverless instances have no background scheduler, so stale public datasets are
 * refreshed after a response is sent, at most at each job's cadence; job locks in the database prevent
 * duplicate runs across instances.
 *  - Without a database (public preview): each instance starts from the build-time snapshot in /tmp.
 *  - With Supabase: the same refresh keeps the shared database current; GitHub Actions can take over
 *    (MONA_EXTERNAL_SCHEDULER=1 turns this off).
 * Every value keeps its real source date; nothing is invented while data is missing.
 */
export const ephemeralInstance = () => !!process.env.VERCEL && process.env.MONA_EXTERNAL_SCHEDULER !== "1";
export const persistentDb = () => !!databaseUrl();

const MAX_AGE_H: Partial<Record<JobId, number>> = {
  market_quotes: 3,
  news: 3,
  macro: 12,
  daily_brief: 24,
  data_quality: 24,
  sec_directory: 24 * 7,
  screener: 24 * 7,
  watchlist_filings: 6,
  watchlist_facts: 24,
};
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
