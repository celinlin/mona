import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { fetchYahoo } from "@/lib/server/providers/market";
import { rateLimit } from "@/lib/server/ratelimit";

const RANGES = new Set(["1mo", "3mo", "6mo", "1y", "5y", "max"]);
const cache = new Map<string, { at: number; body: unknown }>();
const TTL = 15 * 60_000;

/** Public chart history (delayed, unofficial provider). Cached 15 min per symbol/range to spare the provider's quota. */
export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const s = sp.get("symbol") ?? "";
  const range = sp.get("range") ?? "1y";
  if (!/^[\w.^=\-]{1,15}$/.test(s) || !RANGES.has(range)) return NextResponse.json({ error: "Paramètres invalides" }, { status: 400 });
  const key = `${s}|${range}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return NextResponse.json(hit.body);
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
  if (!rateLimit(`quote:${ip}`, 60, 60_000)) return NextResponse.json({ error: "Trop de requêtes, réessayez dans une minute." }, { status: 429 });
  try {
    const q = await fetchYahoo(s, range);
    const body = q ? { ...q, provider: "Yahoo Finance (différé, non officiel)" } : { disabled: true };
    cache.set(key, { at: Date.now(), body });
    if (cache.size > 500) cache.delete(cache.keys().next().value!);
    return NextResponse.json(body);
  } catch (e) {
    return NextResponse.json({ error: `Source indisponible : ${(e as Error).message}` }, { status: 502 });
  }
}
