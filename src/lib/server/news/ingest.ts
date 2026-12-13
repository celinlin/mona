import "server-only";
import { q, tx } from "../db";
import { enabledFeeds, getFeed } from "./feeds";
import { fetchFeeds } from "./fetch";
import { categoriesOf, classifyItem, linkEntities } from "./classify";
import { clusterItems, rankStories } from "./cluster";
import type { ClusterInput, RawNewsItem } from "./types";
import { recordCheck } from "../verify/checks";

/**
 * News pipeline (scheduled every 3 h):
 *  1. conditional requests (ETag / Last-Modified stored in feed_state) → only new data;
 *  2. validate (parser rejects items without title/link), classify, link companies;
 *  3. upsert articles by content hash (idempotent), store headline + link + feed excerpt only;
 *  4. re-cluster the last 72 h into stories, rank with transparent components.
 */
/** Patterns of automated, low-information items (insider filings recaps, generic price moves). */
const ROUTINE = [
  /\b(achète|vend|cède)\b.{0,60}\b(actions?|titres?)\b/i,
  /\b(buys|sells|purchases|acquires)\b.{0,40}\$[\d.,]+\s*(k|m|million)?\s*(in|of|worth of)\b.{0,30}\b(stock|shares)\b/i,
  /\b(director|administrateur|insider|initié|PDG|CEO|CFO|EVP|SVP)\b.{0,60}\b(buys|sells|achète|vend)\b/i,
  /\bstock (rises|falls|jumps|drops|slips)\b/i,
];

export async function ingestNews() {
  const feeds = enabledFeeds();
  const state = await q<{ feed_id: string; etag: string | null; last_modified: string | null }>("select feed_id, etag, last_modified from feed_state");
  const since = Object.fromEntries(state.map((s) => [s.feed_id, { etag: s.etag ?? undefined, lastModified: s.last_modified ?? undefined }]));
  const res = await fetchFeeds(feeds, { since });

  for (const r of res.results) {
    await q(
      `insert into feed_state (feed_id, etag, last_modified, last_status, last_ok_at, last_error, updated_at)
       values ($1,$2,$3,$4, case when $5 then now() end, $6, now())
       on conflict (feed_id) do update set etag = coalesce(excluded.etag, feed_state.etag), last_modified = coalesce(excluded.last_modified, feed_state.last_modified),
         last_status = excluded.last_status, last_ok_at = coalesce(excluded.last_ok_at, feed_state.last_ok_at), last_error = excluded.last_error, updated_at = now()`,
      [r.feedId, r.etag ?? null, r.lastModified ?? null, r.status, r.ok, r.ok ? null : (r.error ?? `HTTP ${r.status}`).slice(0, 300)],
    );
  }

  // company directory for entity linking: tracked companies first, then the SEC directory
  const directory = await q<{ ticker: string; name: string; cik: string }>(
    "select distinct on (cik) ticker, name, cik from ticker_directory order by cik, length(ticker)",
  );

  const existing = new Set(
    (await q<{ id: string }>("select id from news_articles where fetched_at > now() - interval '30 days'")).map((r) => r.id),
  );
  const fresh = res.items.filter((it) => !existing.has(it.contentHash));
  // multi-row inserts: one round trip per 200 articles (matters against a remote database)
  const articleRows = fresh.map((it) => {
    const feed = getFeed(it.feedId);
    const cats = categoriesOf(classifyItem(it, { feed }));
    const cos = linkEntities(it, directory).map((m) => ({ ticker: m.ticker, name: m.name }));
    return [it.contentHash, it.feedId, it.sourceName, it.publisher, it.sourceKind, it.title, it.url, it.summary, it.author, it.language, it.publishedAt, it.fetchedAt, JSON.stringify(cats), JSON.stringify(cos)];
  });
  for (let i = 0; i < articleRows.length; i += 200) {
    const chunk = articleRows.slice(i, i + 200);
    const values = chunk.map((_, k) => `(${Array.from({ length: 14 }, (_, j) => `$${k * 14 + j + 1}${j >= 12 ? "::jsonb" : ""}`).join(",")})`).join(",");
    await q(
      `insert into news_articles (id, feed_id, source, publisher, kind, title, url, summary, author, language, published_at, fetched_at, categories, companies)
       values ${values} on conflict (id) do nothing`,
      chunk.flat(),
    );
  }

  // re-cluster the recent window
  type Row = { id: string; feed_id: string; source: string; publisher: string | null; kind: string; title: string; url: string; summary: string | null; author: string | null; language: string | null; published_at: string | null; fetched_at: string; categories: string[]; companies: { ticker: string }[] };
  const recent = await q<Row>("select * from news_articles where coalesce(published_at, fetched_at) > now() - interval '72 hours'");
  const inputs: ClusterInput[] = recent.map((r) => ({
    guid: null,
    title: r.title,
    url: r.url,
    publishedAt: r.published_at,
    publishedAtRaw: null,
    publishedAtTimezone: null,
    updatedAt: null,
    summary: r.summary,
    author: r.author,
    feedCategories: [],
    feedId: r.feed_id,
    sourceName: r.source,
    publisher: r.publisher ?? r.source,
    sourceKind: r.kind as RawNewsItem["sourceKind"],
    language: r.language ?? "en",
    fetchedAt: r.fetched_at,
    contentHash: r.id,
    categories: r.categories as ClusterInput["categories"],
    companies: r.companies.map((c) => c.ticker),
  }));
  const ranked = rankStories(clusterItems(inputs), new Date()).map((r) => {
    // Transparent editorial rule: routine insider-transaction notices and automated price recaps are demoted.
    const t = r.story.headline.title;
    const routine = ROUTINE.find((re) => re.test(t));
    if (!routine) return r;
    return {
      ...r,
      score: r.score * 0.15,
      components: [...r.components, { name: "routine", value: -0.85, explanation: "Avis de routine (transaction d'initié, récapitulatif automatique) : relégué" }],
    };
  });
  const names = new Map(directory.map((d) => [d.ticker, d.name]));
  await tx(async (t) => {
    const storyRows = ranked.map(({ story: s, score, components }) => [
      s.id,
      s.headline.title,
      s.items.find((i) => i.url === s.headline.url)?.contentHash ?? null,
      s.hasFeedDates ? s.firstSeenAt : null,
      s.hasFeedDates ? s.latestAt : null,
      JSON.stringify(s.categories),
      JSON.stringify(s.companies.map((tk) => ({ ticker: tk, name: names.get(tk) }))),
      s.sourceCount,
      score,
      JSON.stringify(components),
    ]);
    const cast = ["", "", "", "::timestamptz", "::timestamptz", "::jsonb", "::jsonb", "::int", "::float8", "::jsonb"];
    for (let i = 0; i < storyRows.length; i += 200) {
      const chunk = storyRows.slice(i, i + 200);
      const values = chunk.map((_, k) => `(${cast.map((c, j) => `$${k * 10 + j + 1}${c}`).join(",")}, now())`).join(",");
      await t.query(
        `insert into news_stories (id, headline, headline_article_id, first_seen_at, latest_at, categories, companies, source_count, score, score_components, updated_at)
         values ${values}
         on conflict (id) do update set headline = excluded.headline, headline_article_id = excluded.headline_article_id, latest_at = excluded.latest_at,
           categories = excluded.categories, companies = excluded.companies, source_count = excluded.source_count, score = excluded.score,
           score_components = excluded.score_components, updated_at = now()`,
        chunk.flat(),
      );
    }
    // story membership: one statement per 500 links
    const links = ranked.flatMap(({ story: s }) => s.items.map((it) => [s.id, it.contentHash] as const));
    for (let i = 0; i < links.length; i += 500) {
      const chunk = links.slice(i, i + 500);
      await t.query(
        `update news_articles a set story_id = v.story_id from (select unnest($1::text[]) story_id, unnest($2::text[]) id) v where a.id = v.id`,
        [chunk.map((l) => l[0]), chunk.map((l) => l[1])],
      );
    }
    await t.query("delete from news_stories where updated_at < now() - interval '7 days'");
  });

  const failed = res.results.filter((r) => !r.ok);
  if (failed.length) await recordCheck("news", "feeds", "missing", "warn", `${failed.length} flux inaccessible(s) : ${failed.map((f) => `${f.feedId} (${f.status || f.error})`).join(", ").slice(0, 400)}`);
  const rejected = res.results.reduce((s, r) => s + r.rejectedCount, 0);
  return {
    status: (failed.length ? (failed.length < feeds.length ? "partial" : "error") : "ok") as "ok" | "partial" | "error",
    message: `${fresh.length} nouvel(s) article(s), ${ranked.length} sujet(s) sur 72 h, ${res.results.filter((r) => r.notModified).length} flux inchangé(s)${failed.length ? `, ${failed.length} en échec` : ""}`,
    items: fresh.length,
    rejected,
  };
}
