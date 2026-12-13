import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseFeed, computeContentHash } from "@/lib/server/news/parse";
import { fetchFeeds, USER_AGENT } from "@/lib/server/news/fetch";
import { classifyItem, linkEntities, categoriesOf } from "@/lib/server/news/classify";
import { clusterItems, rankStories, titleSimilarity } from "@/lib/server/news/cluster";
import { canonicalizeUrl, parseFeedDate, stripHtml, truncateAtWord } from "@/lib/server/news/text";
import { FEEDS } from "@/lib/server/news/feeds";
import type { ClusterInput, FeedDef, FetcherInit, FetcherResponse, RawNewsItem } from "@/lib/server/news/types";

// All fixtures are fake, hand-written test data (example.com / example.org).
const FIX = path.resolve(import.meta.dirname, "fixtures/news");
const fixture = (name: string) => readFileSync(path.join(FIX, name), "utf8");

const FETCHED_AT = "2026-12-13T00:00:00.000Z";

function testFeed(over: Partial<FeedDef> = {}): FeedDef {
  return {
    id: "test-wire",
    name: "Example Wire",
    publisher: "Example Wire Ltd",
    url: "https://news.example.com/rss.xml",
    homepage: "https://news.example.com/",
    kind: "media",
    language: "en",
    categories: ["markets"],
    region: "global",
    usage: "test fixture",
    refreshMinutes: 30,
    verifiedAt: "2026-12-13",
    format: "rss2",
    enabled: true,
    ...over,
  };
}

/* ---------------------------------------------------------------- parse */

describe("parseFeed — RSS 2.0", () => {
  const res = parseFeed(fixture("rss2.xml"), testFeed(), FETCHED_AT);
  const byTitle = (t: string) => res.items.find((i) => i.title.startsWith(t));

  it("detects format and splits accepted / rejected items", () => {
    expect(res.format).toBe("rss2");
    expect(res.error).toBeUndefined();
    expect(res.items.map((i) => i.title)).toEqual([
      "Example Corp & Partners report record quarterly profit",
      "Undated test headline about the euro area economy",
      "Permalink guid used as link",
      "Item with a long description",
      "Item with an unparseable date",
    ]);
    expect(res.rejected.map((r) => r.reason).sort()).toEqual(["invalid_url", "missing_title", "missing_url"]);
    const noLink = res.rejected.find((r) => r.reason === "missing_url")!;
    expect(noLink).toMatchObject({ feedId: "test-wire", title: "Item without any link", guid: "ex-0003", url: null });
  });

  it("handles CDATA, entities and HTML stripping; strips tracking params and fragments", () => {
    const it0 = byTitle("Example Corp")!;
    expect(it0.url).toBe("https://news.example.com/markets/example-corp-profit?id=42");
    expect(it0.summary).toBe("Example Corp said net income rose 12% — its best quarter. Shares were up “sharply”.");
    expect(it0.summary).not.toMatch(/alert|<|&/);
    expect(it0.publishedAt).toBe("2026-12-11T19:00:00.000Z");
    expect(it0.publishedAtTimezone).toBe("explicit");
    expect(it0.publishedAtRaw).toBe("Fri, 11 Dec 2026 14:00:00 -0500");
    expect(it0.author).toBe("Jane Tester");
    expect(it0.guid).toBe("ex-0001");
    expect(it0.feedCategories).toEqual(["Markets", "Earnings"]);
    expect(it0.language).toBe("en");
    expect(it0).toMatchObject({ feedId: "test-wire", sourceName: "Example Wire", publisher: "Example Wire Ltd", sourceKind: "media", fetchedAt: FETCHED_AT });
    expect(it0.contentHash).toBe(computeContentHash(it0.title, it0.url));
    expect(it0.contentHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("keeps a missing date as null (never 'now') and decodes double-encoded entities", () => {
    const u = byTitle("Undated")!;
    expect(u.publishedAt).toBeNull();
    expect(u.publishedAtRaw).toBeNull();
    expect(u.publishedAtTimezone).toBeNull();
    expect(u.summary).toBe("Escaped HTML & double-encoded 'quotes'.");
    expect(u.author).toBeNull();
    const bad = byTitle("Item with an unparseable date")!;
    expect(bad.publishedAt).toBeNull();
    expect(bad.publishedAtRaw).toBe("sometime last week");
    // description identical to title -> no summary
    expect(bad.summary).toBeNull();
  });

  it("uses a permalink guid as URL and extracts RSS author names", () => {
    const p = byTitle("Permalink")!;
    expect(p.url).toBe("https://news.example.com/permalink-guid");
    expect(p.author).toBe("Example Desk");
  });

  it("truncates long summaries at a word boundary and flags zone-less dates", () => {
    const l = byTitle("Item with a long description")!;
    expect(l.summary!.length).toBeLessThanOrEqual(401);
    expect(l.summary!.endsWith("…")).toBe(true);
    expect(l.summary!.slice(0, -1)).not.toMatch(/\s$/);
    expect(l.publishedAt).toBe("2026-12-12T11:00:00.000Z");
    expect(l.publishedAtTimezone).toBe("assumed_utc");
  });
});

describe("parseFeed — Atom and RSS 1.0", () => {
  it("parses Atom: alternate link resolved against xml:base, html title/summary, author, published vs updated", () => {
    const res = parseFeed(fixture("atom.xml"), testFeed({ id: "test-atom", language: "en", format: "atom" }), FETCHED_AT);
    expect(res.format).toBe("atom");
    expect(res.items).toHaveLength(2);
    const [a, b] = res.items;
    expect(a.title).toBe("La banque centrale démo maintient ses taux inchangés");
    expect(a.url).toBe("https://blog.example.org/posts/taux-inchanges?page=2");
    expect(a.publishedAt).toBe("2026-12-12T07:00:00.000Z");
    expect(a.updatedAt).toBe("2026-12-12T08:30:00.000Z");
    expect(a.summary).toBe("Résumé fictif pour les tests.");
    expect(a.author).toBe("Auteur Fictif");
    expect(a.guid).toBe("tag:blog.example.org,2026:1");
    expect(a.feedCategories).toEqual(["politique-monetaire"]);
    expect(a.language).toBe("fr"); // from xml:lang
    expect(b.publishedAt).toBe("2026-12-11T07:00:00.000Z");
    expect(b.summary).toBe("Some xhtml summary.");
    expect(b.author).toBeNull();
    expect(res.rejected).toEqual([
      { feedId: "test-atom", reason: "missing_url", title: "Entry without link", url: null, guid: "tag:blog.example.org,2026:3" },
    ]);
  });

  it("parses RSS 1.0 / RDF with dc:date and dc:creator", () => {
    const res = parseFeed(fixture("rdf.xml"), testFeed({ id: "test-rdf", kind: "official", format: "rss1" }), FETCHED_AT);
    expect(res.format).toBe("rss1");
    expect(res.items).toHaveLength(2);
    expect(res.items[0]).toMatchObject({
      title: "Test committee publishes example liquidity principles",
      url: "https://rdf.example.com/a",
      publishedAt: "2026-12-08T10:00:00.000Z",
      author: "Example Committee",
      summary: "Fake description & more.",
      guid: "https://rdf.example.com/a",
      feedCategories: ["Banking"],
      sourceKind: "official",
    });
    expect(res.items[1].publishedAt).toBeNull();
  });

  it("reports a non-feed document without throwing", () => {
    const res = parseFeed(fixture("not-a-feed.html"), testFeed(), FETCHED_AT);
    expect(res.format).toBe("unknown");
    expect(res.items).toEqual([]);
    expect(res.error).toMatch(/not an RSS\/Atom document/);
    expect(parseFeed("", testFeed(), FETCHED_AT).error).toBeTruthy();
  });
});

describe("text helpers", () => {
  it("canonicalizes URLs", () => {
    expect(canonicalizeUrl("https://Example.com:443/a?utm_source=x&b=1&fbclid=z&at_medium=RSS#frag")).toBe("https://example.com/a?b=1");
    expect(canonicalizeUrl("https://example.com/a?mod=rss_markets_main&mod2=keep")).toBe("https://example.com/a?mod2=keep");
    expect(canonicalizeUrl("https://example.com/a?type=RSS&type2=x")).toBe("https://example.com/a?type2=x");
    expect(canonicalizeUrl("/rel", "https://example.com/feed.xml")).toBe("https://example.com/rel");
    expect(canonicalizeUrl("ftp://example.com/x")).toBeNull();
    expect(canonicalizeUrl("not a url")).toBeNull();
  });
  it("strips html and truncates", () => {
    expect(stripHtml("<p>a&nbsp;<b>b</b></p><style>x{}</style>c")).toBe("a b c");
    expect(truncateAtWord("one two three four", 9)).toBe("one two…");
  });
  it("parses dates without inventing", () => {
    expect(parseFeedDate("Fri, 11 Dec 2026 10:00:00 Z")?.iso).toBe("2026-12-11T10:00:00.000Z");
    expect(parseFeedDate("Fri, 11 Dec 2026 14:00:00 EST")?.iso).toBe("2026-12-11T19:00:00.000Z");
    expect(parseFeedDate("")).toBeNull();
    expect(parseFeedDate(undefined)).toBeNull();
    expect(parseFeedDate("n/a")).toBeNull();
  });
});

/* ---------------------------------------------------------------- fetch */

type Call = { url: string; headers: Record<string, string> };

describe("fetchFeeds", () => {
  const feedA = testFeed({ id: "a", url: "https://a.example.com/rss" });
  const feedB = testFeed({ id: "b", url: "https://b.example.com/rss" });
  const feedC = testFeed({ id: "c", url: "https://c.example.com/atom", format: "atom" });

  it("sends conditional headers and handles 304 Not Modified", async () => {
    const calls: Call[] = [];
    const fetcher = async (url: string, init?: FetcherInit): Promise<FetcherResponse> => {
      calls.push({ url, headers: init!.headers });
      if (init!.headers["If-None-Match"] === '"v1"') return { status: 304, text: "", headers: {} };
      return { status: 200, text: fixture("rss2.xml"), headers: { ETag: '"v1"', "Last-Modified": "Fri, 11 Dec 2026 16:00:13 GMT" } };
    };

    const first = await fetchFeeds([feedA], { fetcher, retryDelayMs: 0 });
    expect(first.results[0]).toMatchObject({ feedId: "a", ok: true, status: 200, notModified: false, itemCount: 5, rejectedCount: 3, etag: '"v1"', lastModified: "Fri, 11 Dec 2026 16:00:13 GMT", format: "rss2" });
    expect(first.items).toHaveLength(5);
    expect(first.rejected).toHaveLength(3);
    expect(calls[0].headers["User-Agent"]).toBe(USER_AGENT);
    expect(calls[0].headers["If-None-Match"]).toBeUndefined();

    const since = { a: { etag: first.results[0].etag, lastModified: first.results[0].lastModified } };
    const second = await fetchFeeds([feedA], { fetcher, since, retryDelayMs: 0 });
    expect(calls[1].headers["If-None-Match"]).toBe('"v1"');
    expect(calls[1].headers["If-Modified-Since"]).toBe("Fri, 11 Dec 2026 16:00:13 GMT");
    expect(second.items).toEqual([]);
    expect(second.results[0]).toMatchObject({ ok: true, status: 304, notModified: true, itemCount: 0, etag: '"v1"', lastModified: "Fri, 11 Dec 2026 16:00:13 GMT" });
  });

  it("one failing feed does not break the others; retries once on 5xx/network errors", async () => {
    const attempts: Record<string, number> = {};
    const fetcher = async (url: string): Promise<FetcherResponse> => {
      attempts[url] = (attempts[url] ?? 0) + 1;
      if (url.startsWith("https://a.")) throw new Error("ECONNRESET");
      if (url.startsWith("https://b.")) {
        return attempts[url] === 1 ? { status: 503, text: "busy", headers: {} } : { status: 200, text: fixture("rdf.xml"), headers: {} };
      }
      return { status: 200, text: fixture("atom.xml"), headers: new Headers({ etag: "W/\"c1\"" }) };
    };
    const res = await fetchFeeds([feedA, feedB, feedC], { fetcher, retryDelayMs: 0, concurrency: 2 });
    expect(res.results.map((r) => r.feedId)).toEqual(["a", "b", "c"]);
    expect(res.results[0]).toMatchObject({ ok: false, status: 0, attempts: 2, itemCount: 0 });
    expect(res.results[0].error).toMatch(/ECONNRESET/);
    expect(res.results[1]).toMatchObject({ ok: true, status: 200, attempts: 2, itemCount: 2, format: "rss1" });
    expect(res.results[2]).toMatchObject({ ok: true, status: 200, attempts: 1, itemCount: 2, etag: 'W/"c1"' });
    expect(res.items.map((i) => i.feedId).sort()).toEqual(["b", "b", "c", "c"]);
  });

  it("does not retry 4xx, reports non-feed bodies and times out slow feeds", async () => {
    let calls = 0;
    const fetcher = async (url: string, init?: FetcherInit): Promise<FetcherResponse> => {
      calls++;
      if (url.startsWith("https://a.")) return { status: 403, text: "denied", headers: {} };
      if (url.startsWith("https://b.")) return { status: 200, text: fixture("not-a-feed.html"), headers: { etag: "x" } };
      return new Promise((_, reject) => init!.signal.addEventListener("abort", () => reject(new Error("aborted"))));
    };
    const res = await fetchFeeds([feedA, feedB, feedC], { fetcher, retryDelayMs: 0, timeoutMs: 50 });
    expect(res.results[0]).toMatchObject({ ok: false, status: 403, attempts: 1, error: "HTTP 403" });
    expect(res.results[1].ok).toBe(false);
    expect(res.results[1].error).toMatch(/not an RSS\/Atom/);
    expect(res.results[1].etag).toBeUndefined();
    expect(res.results[2]).toMatchObject({ ok: false, status: 0, attempts: 2 });
    expect(res.results[2].error).toMatch(/timeout/);
    expect(calls).toBe(4);
  });

  it("respects the concurrency bound", async () => {
    let active = 0;
    let peak = 0;
    const feeds = Array.from({ length: 7 }, (_, i) => testFeed({ id: `f${i}`, url: `https://f${i}.example.com/rss` }));
    const fetcher = async (): Promise<FetcherResponse> => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return { status: 200, text: fixture("rdf.xml"), headers: {} };
    };
    const res = await fetchFeeds(feeds, { fetcher, concurrency: 3 });
    expect(peak).toBeLessThanOrEqual(3);
    expect(res.results.every((r) => r.ok)).toBe(true);
  });
});

/* ------------------------------------------------------------- classify */

describe("classifyItem", () => {
  it("classifies English text and explains matches", () => {
    const m = classifyItem({ title: "ECB raises interest rates as inflation persists in the euro area" });
    expect(categoriesOf(m)).toEqual(expect.arrayContaining(["central_banks", "economy", "europe"]));
    const cb = m.find((x) => x.category === "central_banks")!;
    expect(cb.keywords).toEqual(expect.arrayContaining(["ECB", "interest rate*"]));
    expect(cb.source).toBe("keyword");
  });

  it("classifies French text (diacritic-insensitive)", () => {
    const m = classifyItem({
      title: "La BCE relève ses taux directeurs face à l'inflation",
      summary: "Nvidia dévoile une nouvelle puce d'IA générative; le pétrole recule.",
    });
    const cats = categoriesOf(m);
    expect(cats).toEqual(expect.arrayContaining(["central_banks", "economy", "ai", "technology", "energy"]));
    expect(m.find((x) => x.category === "ai")!.keywords).toEqual(expect.arrayContaining(["IA", "IA generative"]));
    expect(m.find((x) => x.category === "energy")!.keywords).toContain("petrole");
  });

  it("does not match acronyms written as ordinary lowercase words", () => {
    const m = classifyItem({ title: "Tell us what you think about the paint", summary: "said the fed-up reader" });
    expect(categoriesOf(m)).not.toContain("us");
    expect(categoriesOf(m)).not.toContain("ai");
    expect(categoriesOf(m)).not.toContain("central_banks");
  });

  it("adds feed default categories with an explicit source", () => {
    const m = classifyItem({ title: "Quiet day" }, { feed: { categories: ["asia"] } });
    expect(m).toEqual([{ category: "asia", keywords: [], source: "feed_default" }]);
  });
});

describe("linkEntities", () => {
  const directory = [
    { ticker: "AAPL", name: "APPLE INC", cik: 320193 },
    { ticker: "NVDA", name: "NVIDIA CORP", cik: 1045810 },
    { ticker: "IT", name: "GARTNER INC", cik: 749251 },
    { ticker: "ALL", name: "ALLSTATE CORP", cik: 899051 },
    { ticker: "A", name: "AGILENT TECHNOLOGIES INC", cik: 1090872 },
    { ticker: "TGT", name: "TARGET CORP", cik: 27419 },
    { ticker: "BRK-B", name: "BERKSHIRE HATHAWAY INC /DE/", cik: 1067983 },
  ];

  it("matches names and explicit ticker forms with evidence", () => {
    const m = linkEntities(
      { title: "Apple and Nvidia (NASDAQ: NVDA) rally", summary: "Traders bought $AAPL and (NYSE: BRK.B) shares." },
      directory,
    );
    const byT = Object.fromEntries(m.map((x) => [x.ticker, x]));
    expect(Object.keys(byT).sort()).toEqual(["AAPL", "BRK-B", "NVDA"]);
    expect(byT.AAPL.evidence).toEqual(['name "Apple" in title', 'cashtag "$AAPL" in summary']);
    expect(byT.NVDA.evidence).toEqual(['ticker "(NASDAQ: NVDA)" in title', 'name "Nvidia" in title']);
    expect(byT.NVDA.cik).toBe(1045810);
  });

  it("never matches bare tickers like IT / ALL / A, lowercase names, or common-word names", () => {
    const m = linkEntities(
      {
        title: "IT spending: ALL analysts give A grade as apple pie prices rise",
        summary: "Target date funds miss their target. Berkshire Hathaway is mentioned by name only.",
      },
      directory,
    );
    expect(m.map((x) => x.ticker)).toEqual(["BRK-B"]); // "Berkshire Hathaway" name only
    expect(linkEntities({ title: "Target Corp beats estimates" }, directory).map((x) => x.ticker)).toEqual(["TGT"]);
    expect(linkEntities({ title: "Shares of $IT jump" }, directory).map((x) => x.ticker)).toEqual(["IT"]);
  });
});

/* -------------------------------------------------------------- cluster */

function item(over: Partial<ClusterInput> & { title: string; url: string; feedId: string }): ClusterInput {
  const base: RawNewsItem = {
    guid: null,
    title: over.title,
    url: over.url,
    publishedAt: "2026-12-12T12:00:00.000Z",
    publishedAtRaw: null,
    publishedAtTimezone: "explicit",
    updatedAt: null,
    summary: null,
    author: null,
    feedCategories: [],
    feedId: over.feedId,
    sourceName: over.feedId,
    publisher: over.feedId,
    sourceKind: "media",
    language: "en",
    fetchedAt: FETCHED_AT,
    contentHash: computeContentHash(over.title, over.url),
  };
  return { ...base, ...over, contentHash: computeContentHash(over.title, over.url) };
}

describe("clusterItems", () => {
  const fed = item({
    feedId: "fed",
    publisher: "Federal Reserve",
    sourceKind: "official",
    title: "Federal Reserve holds interest rates steady, signals two cuts in 2027",
    url: "https://fed.example.com/press/1",
    publishedAt: "2026-12-12T19:00:00.000Z",
    categories: ["central_banks", "us"],
  });
  const fedDup = { ...fed, feedId: "fed-monetary", sourceName: "fed-monetary" }; // same URL, other feed of same publisher
  const media = item({
    feedId: "wire",
    publisher: "Example Wire",
    title: "Fed holds interest rates steady and signals two cuts in 2027",
    url: "https://wire.example.com/fed-holds",
    publishedAt: "2026-12-12T18:55:00.000Z",
    categories: ["markets"],
    companies: [],
  });
  const media2 = item({
    feedId: "daily",
    publisher: "Example Daily",
    title: "Fed holds rates steady, signals two interest cuts in 2027",
    url: "https://daily.example.com/fed",
    publishedAt: "2026-12-13T02:00:00.000Z",
  });
  const other = item({
    feedId: "wire",
    publisher: "Example Wire",
    title: "Example Corp unveils new phone with satellite messaging",
    url: "https://wire.example.com/phone",
    publishedAt: "2026-12-12T15:00:00.000Z",
    categories: ["technology"],
    companies: ["EXMP"],
  });
  const stale = item({
    feedId: "daily",
    publisher: "Example Daily",
    title: "Federal Reserve holds interest rates steady, signals two cuts in 2027",
    url: "https://daily.example.com/old",
    publishedAt: "2026-12-05T12:00:00.000Z",
  });

  it("merges near-identical titles across sources and keeps distinct stories apart", () => {
    expect(titleSimilarity(fed.title, media.title)).toBeGreaterThanOrEqual(0.6);
    const stories = clusterItems([media, fed, fedDup, other, media2, stale]);
    expect(stories).toHaveLength(3);
    const s = stories.find((x) => x.items.some((i) => i.url === fed.url))!;
    expect(s.items.map((i) => i.feedId).sort()).toEqual(["daily", "fed", "fed-monetary", "wire"]);
    expect(s.sourceCount).toBe(3); // Fed (2 feeds) + Example Wire + Example Daily
    expect(s.hasOfficialSource).toBe(true);
    // official beats the earlier media item for the headline
    expect(s.headline).toMatchObject({ feedId: "fed", url: fed.url, sourceKind: "official" });
    expect(s.firstSeenAt).toBe("2026-12-12T18:55:00.000Z");
    expect(s.latestAt).toBe("2026-12-13T02:00:00.000Z");
    expect(s.categories).toEqual(["markets", "us", "central_banks"]);
    expect(s.items.find((i) => i.feedId === "wire")!.matchedBy).toBe("seed");
    expect(s.items.find((i) => i.feedId === "fed-monetary")!.matchedBy).toBe("exact_url");
    expect(s.items.find((i) => i.feedId === "daily")!.matchedBy).toBe("near_title");

    // the week-old identical title is outside the 36 h window
    const old = stories.find((x) => x.items.some((i) => i.url === stale.url))!;
    expect(old.items).toHaveLength(1);
    const phone = stories.find((x) => x.items.some((i) => i.url === other.url))!;
    expect(phone.items).toHaveLength(1);
    expect(phone.companies).toEqual(["EXMP"]);
  });

  it("does not merge templated series from one publisher or titles with conflicting numbers", () => {
    const n1 = item({ feedId: "boe", publisher: "Bank", title: "Foreign Currency Reserves 2026 – Market Notice 21 September 2026", url: "https://bank.example.com/n21" });
    const n2 = item({ feedId: "boe", publisher: "Bank", title: "Foreign Currency Reserves 2026 – Market Notice 22 September 2026", url: "https://bank.example.com/n22" });
    expect(clusterItems([n1, n2])).toHaveLength(2);
    const d1 = item({ feedId: "x", publisher: "X", title: "Example index falls 3% as traders weigh rates outlook", url: "https://x.example.com/1" });
    const d2 = item({ feedId: "y", publisher: "Y", title: "Example index falls 5% as traders weigh rates outlook", url: "https://y.example.com/1" });
    expect(clusterItems([d1, d2])).toHaveLength(2);
    // opt-in: same-publisher near duplicates
    const s1 = item({ feedId: "amf", publisher: "AMF", title: "Consultation publique sur l'éligibilité de certains actifs des OPCVM", url: "https://amf.example.com/1" });
    const s2 = item({ feedId: "amf", publisher: "AMF", title: "L'AMF lance une consultation publique sur l'éligibilité de certains actifs des OPCVM", url: "https://amf.example.com/2" });
    expect(clusterItems([s1, s2])).toHaveLength(2);
    expect(clusterItems([s1, s2], { sameSourceNearDuplicates: true })).toHaveLength(1);
  });

  it("produces stable ids independent of input order", () => {
    const a = clusterItems([media, fed, other]).map((s) => s.id).sort();
    const b = clusterItems([other, fed, media]).map((s) => s.id).sort();
    expect(a).toEqual(b);
  });

  it("treats undated items honestly", () => {
    const u = item({ feedId: "nikkei", title: "Undated story about Example Corp results", url: "https://asia.example.com/u", publishedAt: null });
    const [s] = clusterItems([u]);
    expect(s.hasFeedDates).toBe(false);
    expect(s.firstSeenAt).toBe(FETCHED_AT); // fetch time, flagged via hasFeedDates
    const [r] = rankStories([s], FETCHED_AT);
    const rec = r.components.find((c) => c.name === "recency")!;
    expect(rec.value).toBe(20); // capped at half of max for undated stories
    expect(rec.explanation).toMatch(/no feed date/);
  });
});

describe("rankStories", () => {
  it("returns transparent score components and ranks multi-source official stories higher", () => {
    const fed = item({ feedId: "fed", publisher: "Federal Reserve", sourceKind: "official", sourceName: "Federal Reserve press", title: "Federal Reserve holds interest rates steady, signals two cuts", url: "https://fed.example.com/1", publishedAt: "2026-12-12T20:00:00.000Z", categories: ["central_banks"] });
    const wire = item({ feedId: "wire", publisher: "Example Wire", title: "Fed holds interest rates steady, signals two cuts", url: "https://wire.example.com/1", publishedAt: "2026-12-12T20:05:00.000Z", categories: ["markets"] });
    const lone = item({ feedId: "wire", publisher: "Example Wire", title: "Example retailer opens a flagship store downtown", url: "https://wire.example.com/2", publishedAt: "2026-12-12T20:05:00.000Z", categories: ["companies"], companies: ["EXR"] });
    const stories = clusterItems([fed, wire, lone]);
    const ranked = rankStories(stories, new Date("2026-12-13T08:05:00.000Z"));

    expect(ranked[0].story.headline.url).toBe(fed.url);
    const comp = Object.fromEntries(ranked[0].components.map((c) => [c.name, c]));
    expect(Object.keys(comp)).toEqual(["recency", "sources", "official", "category", "companies"]);
    expect(comp.recency.value).toBeCloseTo(20, 1); // 12 h old, half-life 12 h, max 40
    expect(comp.recency.explanation).toMatch(/12 h old/);
    expect(comp.sources.value).toBe(8);
    expect(comp.official.value).toBe(10);
    expect(comp.official.explanation).toContain("Federal Reserve press");
    expect(comp.category).toMatchObject({ value: 8 });
    expect(comp.category.explanation).toContain("central_banks");
    expect(ranked[0].score).toBeCloseTo(ranked[0].components.reduce((s, c) => s + c.value, 0), 5);

    const loneRank = ranked[1];
    expect(loneRank.components.find((c) => c.name === "companies")!.value).toBe(2);
    expect(loneRank.components.find((c) => c.name === "official")!.explanation).toBe("no official source");
    expect(ranked[0].score).toBeGreaterThan(loneRank.score);
  });
});

/* -------------------------------------------------------------- registry */

describe("feed registry", () => {
  it("is well-formed and never points at fixtures", () => {
    const ids = new Set<string>();
    for (const f of FEEDS) {
      expect(ids.has(f.id)).toBe(false);
      ids.add(f.id);
      expect(f.url).toMatch(/^https:\/\//);
      expect(f.url).not.toMatch(/example\.(com|org)/);
      expect(["official", "media"]).toContain(f.kind);
      expect(f.verifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(f.usage.length).toBeGreaterThan(20);
    }
  });
});
