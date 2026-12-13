import "server-only";

export class ProviderError extends Error {
  constructor(
    public provider: string,
    message: string,
    public status?: number,
    public retryable = false,
    public code: "http" | "network" | "quota" | "parse" = "http",
  ) {
    super(`[${provider}] ${message}`);
  }
}

/** Daily request budgets of free tiers (calls per UTC day). Undefined = no published daily cap (rate limit only). */
export const DAILY_QUOTA: Record<string, number> = {
  bls: 25, // BLS public API v1 without key
  alphavantage: 25, // free key
  yahoo: 2000, // self-imposed courtesy budget for an unofficial endpoint
  nyfed: 500,
  fred: 1000,
};

/** Serialises requests per host to respect provider rate limits (SEC: 10 req/s max). */
const lastCall = new Map<string, number>();
const MIN_INTERVAL: Record<string, number> = {
  "data.sec.gov": 150,
  "www.sec.gov": 150,
  "query1.finance.yahoo.com": 120,
  "filings.xbrl.org": 1500, // volunteer-run registry: stay well under its rate limit
  "api.gleif.org": 250,
};

async function pace(host: string) {
  const gap = MIN_INTERVAL[host] ?? 0;
  if (!gap) return;
  const last = lastCall.get(host) ?? 0;
  const wait = last + gap - Date.now();
  lastCall.set(host, Math.max(Date.now(), last + gap));
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}

// Quota accounting is persisted in provider_usage (best effort: never blocks a request on DB failure).
const memUsage = new Map<string, number>();
async function usageToday(provider: string): Promise<number> {
  try {
    const { one } = await import("../db");
    const r = await one<{ calls: number }>("select calls from provider_usage where provider = $1 and day = current_date", [provider]);
    return r?.calls ?? 0;
  } catch {
    return memUsage.get(provider) ?? 0;
  }
}
async function recordUsage(provider: string, ok: boolean) {
  memUsage.set(provider, (memUsage.get(provider) ?? 0) + 1);
  try {
    const { q } = await import("../db");
    await q(
      `insert into provider_usage (provider, day, calls, errors) values ($1, current_date, 1, $2)
       on conflict (provider, day) do update set calls = provider_usage.calls + 1, errors = provider_usage.errors + excluded.errors`,
      [provider, ok ? 0 : 1],
    );
  } catch {
    /* usage accounting must never break ingestion */
  }
}

export async function httpGet(
  provider: string,
  url: string,
  opts: { headers?: Record<string, string>; timeoutMs?: number; retries?: number } = {},
): Promise<Response> {
  const cap = DAILY_QUOTA[provider];
  if (cap !== undefined && (await usageToday(provider)) >= cap) {
    throw new ProviderError(provider, `Quota API atteint (${cap} requêtes/jour)`, 429, false, "quota");
  }
  const host = new URL(url).host;
  const retries = opts.retries ?? 2;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    await pace(host);
    try {
      const res = await fetch(url, {
        headers: opts.headers,
        signal: AbortSignal.timeout(opts.timeoutMs ?? 20000),
        cache: "no-store",
      });
      void recordUsage(provider, res.ok);
      if (res.ok) return res;
      const retryable = res.status === 429 || res.status >= 500;
      lastErr = new ProviderError(provider, `HTTP ${res.status} sur ${new URL(url).host}`, res.status, retryable);
      if (!retryable) throw lastErr;
      if (res.status === 429 && attempt < retries) {
        // honour the server's back-off (capped) instead of hammering it
        const ra = Number(res.headers.get("retry-after"));
        await new Promise((r) => setTimeout(r, Math.min(Number.isFinite(ra) && ra > 0 ? ra * 1000 : 3000 * 2 ** attempt, 20000)));
      }
    } catch (e) {
      if (e instanceof ProviderError && !e.retryable) throw e;
      if (!(e instanceof ProviderError)) void recordUsage(provider, false);
      lastErr = e instanceof ProviderError ? e : new ProviderError(provider, `Échec réseau : ${(e as Error).message}`, undefined, true, "network");
    }
    if (attempt < retries) await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
  }
  throw lastErr;
}

export function secUserAgent() {
  // SEC fair-access policy requires a descriptive User-Agent with a contact (set SEC_USER_AGENT).
  return process.env.SEC_USER_AGENT ?? "mona research admin@mona-research.local";
}
