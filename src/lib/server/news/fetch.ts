import "server-only";
import { parseFeed } from "./parse";
import type {
  FeedDef,
  FeedFetchResult,
  Fetcher,
  FetcherResponse,
  FetchFeedsOptions,
  FetchFeedsResult,
  RawNewsItem,
  RejectedItem,
} from "./types";

/** Generic client id — deliberately carries no personal information. */
export const USER_AGENT = "mona-research/1.0 (+personal research tool)";

const DEFAULTS = {
  timeoutMs: 15_000,
  concurrency: 4,
  retryDelayMs: 1_000,
  maxBodyChars: 5_000_000,
};

/** Default fetcher: global fetch, follows redirects, generic User-Agent. */
export const defaultFetcher: Fetcher = async (url, init) => {
  const res = await fetch(url, {
    method: "GET",
    headers: init?.headers,
    signal: init?.signal,
    redirect: "follow",
    cache: "no-store",
  });
  const text = res.status === 304 ? "" : await res.text();
  return { status: res.status, text, headers: res.headers };
};

function header(h: FetcherResponse["headers"], name: string): string | undefined {
  if (typeof (h as Headers).get === "function") return (h as Headers).get(name) ?? undefined;
  const rec = h as Record<string, string | undefined>;
  const lower = name.toLowerCase();
  for (const k of Object.keys(rec)) if (k.toLowerCase() === lower) return rec[k] ?? undefined;
  return undefined;
}

class TimeoutError extends Error {}

async function withTimeout<T>(fn: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ctrl.abort();
      reject(new TimeoutError(`timeout after ${ms} ms`));
    }, ms);
  });
  try {
    return await Promise.race([fn(ctrl.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const sleep = (ms: number) => (ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : Promise.resolve());

async function fetchOne(
  feed: FeedDef,
  opts: Required<Pick<FetchFeedsOptions, "timeoutMs" | "retryDelayMs" | "maxBodyChars">> & {
    fetcher: Fetcher;
    since: FetchFeedsOptions["since"];
    now: () => Date;
  },
): Promise<{ result: FeedFetchResult; items: RawNewsItem[]; rejected: RejectedItem[] }> {
  const started = Date.now();
  const prev = opts.since?.[feed.id];
  const headers: Record<string, string> = {
    "User-Agent": USER_AGENT,
    Accept: "application/rss+xml, application/atom+xml, application/rdf+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.5",
  };
  if (prev?.etag) headers["If-None-Match"] = prev.etag;
  if (prev?.lastModified) headers["If-Modified-Since"] = prev.lastModified;

  let attempts = 0;
  let res: FetcherResponse | null = null;
  let lastError: string | undefined;

  while (attempts < 2) {
    attempts++;
    try {
      res = await withTimeout((signal) => opts.fetcher(feed.url, { headers, signal }), opts.timeoutMs);
      lastError = undefined;
      if (res.status >= 500 && attempts < 2) {
        lastError = `HTTP ${res.status}`;
        await sleep(opts.retryDelayMs * attempts);
        continue;
      }
      break;
    } catch (e) {
      res = null;
      lastError = e instanceof TimeoutError ? e.message : `network error: ${(e as Error)?.message ?? String(e)}`;
      if (attempts < 2) await sleep(opts.retryDelayMs * attempts);
    }
  }

  const fetchedAt = opts.now().toISOString();
  const base: FeedFetchResult = {
    feedId: feed.id,
    ok: false,
    status: res?.status ?? 0,
    itemCount: 0,
    rejectedCount: 0,
    durationMs: 0,
    notModified: false,
    attempts,
    fetchedAt,
  };
  const done = (r: Partial<FeedFetchResult>, items: RawNewsItem[] = [], rejected: RejectedItem[] = []) => ({
    result: { ...base, ...r, durationMs: Date.now() - started },
    items,
    rejected,
  });

  if (!res) return done({ error: lastError ?? "unknown error" });

  const etag = header(res.headers, "etag");
  const lastModified = header(res.headers, "last-modified");

  if (res.status === 304) {
    // Nothing new: keep the previous validators unless the server sent fresh ones.
    return done({
      ok: true,
      notModified: true,
      etag: etag ?? prev?.etag,
      lastModified: lastModified ?? prev?.lastModified,
    });
  }
  if (res.status < 200 || res.status >= 300) {
    return done({ error: lastError ?? `HTTP ${res.status}` });
  }
  if (typeof res.text !== "string" || !res.text.trim()) return done({ error: "empty body", etag, lastModified });
  if (res.text.length > opts.maxBodyChars) {
    return done({ error: `body too large (${res.text.length} chars > ${opts.maxBodyChars})` });
  }

  const parsed = parseFeed(res.text, feed, fetchedAt);
  if (parsed.error) {
    // Do not store validators for an unparseable body: next run must refetch.
    return done({ error: parsed.error, format: parsed.format });
  }
  return done(
    {
      ok: true,
      etag,
      lastModified,
      itemCount: parsed.items.length,
      rejectedCount: parsed.rejected.length,
      format: parsed.format,
    },
    parsed.items,
    parsed.rejected,
  );
}

/**
 * Fetch and parse feeds with bounded concurrency, per-attempt timeout, one
 * retry (with backoff) on 5xx / network errors / timeouts, and conditional
 * requests (If-None-Match / If-Modified-Since) from `since`.
 *
 * Never throws because of a single feed: each feed gets its own result row.
 * Results are returned in the same order as `feeds`.
 */
export async function fetchFeeds(feeds: readonly FeedDef[], opts: FetchFeedsOptions = {}): Promise<FetchFeedsResult> {
  const cfg = {
    fetcher: opts.fetcher ?? defaultFetcher,
    since: opts.since,
    timeoutMs: opts.timeoutMs ?? DEFAULTS.timeoutMs,
    retryDelayMs: opts.retryDelayMs ?? DEFAULTS.retryDelayMs,
    maxBodyChars: opts.maxBodyChars ?? DEFAULTS.maxBodyChars,
    now: opts.now ?? (() => new Date()),
  };
  const concurrency = Math.max(1, Math.floor(opts.concurrency ?? DEFAULTS.concurrency));

  const out: Array<Awaited<ReturnType<typeof fetchOne>>> = new Array(feeds.length);
  let next = 0;
  const worker = async () => {
    while (next < feeds.length) {
      const i = next++;
      const feed = feeds[i];
      try {
        out[i] = await fetchOne(feed, cfg);
      } catch (e) {
        // Defensive: fetchOne should not throw, but a buggy fetcher/clock must not sink the batch.
        out[i] = {
          result: {
            feedId: feed.id,
            ok: false,
            status: 0,
            error: `internal error: ${(e as Error)?.message ?? String(e)}`,
            itemCount: 0,
            rejectedCount: 0,
            durationMs: 0,
            notModified: false,
            attempts: 0,
            fetchedAt: new Date().toISOString(),
          },
          items: [],
          rejected: [],
        };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, feeds.length) }, worker));

  return {
    items: out.flatMap((o) => o.items),
    rejected: out.flatMap((o) => o.rejected),
    results: out.map((o) => o.result),
  };
}
