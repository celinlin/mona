import { NextResponse } from "next/server";
import { apiUser } from "@/lib/server/auth";
import { asUser, q } from "@/lib/server/db";
import { ensureTickerDirectory, searchDirectory } from "@/lib/server/providers/sec";
import { EXCHANGE_LABEL, searchEuIssuers } from "@/lib/server/providers/esef";
import { rateLimit } from "@/lib/server/ratelimit";

/** Universal search: companies (public), news (public), and — when signed in — the user's documents and notes (RLS). */
export async function GET(req: Request) {
  const query = new URL(req.url).searchParams.get("q")?.slice(0, 80).trim() ?? "";
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0] ?? "local";
  if (!rateLimit(`search:${ip}`, 120, 60_000)) return NextResponse.json({ error: "Trop de requêtes" }, { status: 429 });
  if (!query) return NextResponse.json({ companies: [], documents: [], news: [], notes: [] });
  await ensureTickerDirectory().catch(() => 0);
  const like = `%${query.replace(/[\\%_]/g, "")}%`;
  const [us, eu, news] = await Promise.all([
    searchDirectory(query, 8),
    searchEuIssuers(query, 8).catch(() => []),
    q<{ id: string; title: string; url: string; source: string; published_at: string | null }>(
      "select id, title, url, source, published_at from news_articles where title ilike $1 order by published_at desc nulls last limit 6",
      [like],
    ),
  ]);
  // US (SEC) and European (ESEF) issuers; a European issuer without an identified listing is opened by its LEI
  const euRows = eu.map((e) => ({ ticker: e.ticker ?? e.lei, name: e.name, exchange: e.exchange ? (EXCHANGE_LABEL[e.exchange] ?? e.exchange) : `Europe · ${e.country ?? "?"}`, region: "eu" as const }));
  const usRows = us.map((c) => ({ ticker: c.ticker, name: c.name, exchange: c.exchange, region: "us" as const }));
  const exact = (t: string) => t.toUpperCase() === query.toUpperCase();
  const companies = [...usRows.filter((c) => exact(c.ticker)), ...euRows.filter((c) => exact(c.ticker)), ...usRows.filter((c) => !exact(c.ticker)).slice(0, 5), ...euRows.filter((c) => !exact(c.ticker)).slice(0, 5)]
    .filter((c, i, a) => a.findIndex((x) => x.ticker === c.ticker) === i)
    .slice(0, 10);
  const u = await apiUser();
  let documents: { id: number; filename: string; issuer: string | null; doc_type: string | null; fiscal_year: number | null }[] = [];
  let notes: { id: number; title: string; ticker: string | null }[] = [];
  if (u) {
    [documents, notes] = await asUser(u.id, async (t) => [
      await t.query<(typeof documents)[number]>("select id, filename, issuer, doc_type, fiscal_year from documents where user_id = $1 and (filename ilike $2 or issuer ilike $2) order by created_at desc limit 6", [u.id, like]),
      await t.query<(typeof notes)[number]>("select j.id, j.title, c.ticker from journal_entries j left join companies c on c.id = j.company_id where j.user_id = $1 and (j.title ilike $2 or j.body ilike $2) order by j.updated_at desc limit 5", [u.id, like]),
    ]);
  }
  return NextResponse.json({ companies, documents, news, notes });
}
