/**
 * News-ingestion types for mona.
 *
 * Product rule: zero invented data. Every field on a RawNewsItem is either
 * copied from the feed (after mechanical cleaning: HTML stripping, entity
 * decoding, tracking-parameter removal, truncation) or derived
 * deterministically from such fields (hashes). Missing data stays `null`.
 */

export type FeedKind = "official" | "media";

export const NEWS_CATEGORIES = [
  "markets",
  "companies",
  "economy",
  "technology",
  "ai",
  "energy",
  "finance",
  "europe",
  "us",
  "asia",
  "crypto",
  "central_banks",
  "earnings",
  "regulation",
  "geopolitics",
] as const;

export type NewsCategory = (typeof NEWS_CATEGORIES)[number];

export type FeedRegion = "global" | "eu" | "euro_area" | "fr" | "uk" | "us" | "asia";

export interface FeedDef {
  /** Stable identifier, used as a foreign key by persistence. */
  id: string;
  /** Human name of the feed (e.g. "ECB press releases"). */
  name: string;
  /** Organisation that publishes the feed; shown as attribution. */
  publisher: string;
  /** Feed URL (verified to answer with RSS/Atom on `verifiedAt`). */
  url: string;
  /** Publisher home page used for attribution links. */
  homepage: string;
  kind: FeedKind;
  /** BCP-47-ish primary language of the feed ("en", "fr"). */
  language: string;
  /** Default categories a feed is about (a hint; not keyword evidence). */
  categories: NewsCategory[];
  region: FeedRegion;
  /** Licence / usage note shown to the user and respected by the app. */
  usage: string;
  /** Suggested minimum minutes between two polls. */
  refreshMinutes: number;
  /** ISO date (YYYY-MM-DD) when the URL was verified to return a valid feed. */
  verifiedAt: string;
  /** Format observed at verification time. */
  format: FeedFormat;
  /** Whether the feed should be polled by default. */
  enabled: boolean;
  /** Free-text caveats observed during verification. */
  notes?: string;
}

export type FeedFormat = "rss2" | "rss1" | "atom";

/** How a publishedAt value was obtained. */
export type DateTimezone =
  /** The feed's date string carried an explicit offset / zone. */
  | "explicit"
  /** The feed's date string had no zone; it was interpreted as UTC. */
  | "assumed_utc";

export interface RawNewsItem {
  /** Feed-provided guid / Atom id / RDF about; null if the feed has none. */
  guid: string | null;
  /** Feed title, HTML-stripped and entity-decoded. Never empty. */
  title: string;
  /** Canonical link: absolute http(s), no fragment, no tracking params. */
  url: string;
  /** ISO 8601 (UTC). null when the feed gives no (parseable) date — never "now". */
  publishedAt: string | null;
  /** The raw date string exactly as the feed gave it (for audit), or null. */
  publishedAtRaw: string | null;
  /** Whether publishedAt had an explicit timezone; null when publishedAt is null. */
  publishedAtTimezone: DateTimezone | null;
  /** ISO 8601 of the feed-provided update date (Atom <updated>), or null. */
  updatedAt: string | null;
  /** Feed-provided description, stripped of HTML, truncated (~400 chars). null if none. */
  summary: string | null;
  /** Author only when the feed names one; null otherwise. */
  author: string | null;
  /** Category labels the feed itself attached to the item (verbatim). */
  feedCategories: string[];
  feedId: string;
  sourceName: string;
  publisher: string;
  sourceKind: FeedKind;
  language: string;
  /** ISO time the feed was fetched (supplied by the caller). */
  fetchedAt: string;
  /** sha256 hex of normalized title + "\n" + canonical url. */
  contentHash: string;
}

export type RejectReason = "missing_title" | "missing_url" | "invalid_url";

export interface RejectedItem {
  feedId: string;
  reason: RejectReason;
  /** Whatever identifying data the item had, for debugging/counting. */
  title: string | null;
  url: string | null;
  guid: string | null;
}

export interface ParseResult {
  /** Detected format, or "unknown" when the document is not a feed. */
  format: FeedFormat | "unknown";
  items: RawNewsItem[];
  rejected: RejectedItem[];
  /** Set when the document could not be parsed as RSS/Atom at all. */
  error?: string;
}

/* ------------------------------------------------------------------ fetch */

export interface FetcherResponse {
  status: number;
  text: string;
  headers: Headers | Record<string, string | undefined>;
}

export interface FetcherInit {
  headers: Record<string, string>;
  signal: AbortSignal;
}

export type Fetcher = (url: string, init?: FetcherInit) => Promise<FetcherResponse>;

export interface ConditionalState {
  etag?: string;
  lastModified?: string;
}

export interface FetchFeedsOptions {
  fetcher?: Fetcher;
  /** Validators from the previous successful fetch, keyed by feed id. */
  since?: Record<string, ConditionalState | undefined>;
  /** Per-attempt timeout. Default 15000 ms. */
  timeoutMs?: number;
  /** Max feeds fetched in parallel. Default 4. */
  concurrency?: number;
  /** Delay before the single retry. Default 1000 ms. */
  retryDelayMs?: number;
  /** Max accepted body size in characters. Default 5_000_000. */
  maxBodyChars?: number;
  /** Clock (for tests). Default () => new Date(). */
  now?: () => Date;
}

export interface FeedFetchResult {
  feedId: string;
  /** true for a 2xx parsed feed or a 304 Not Modified. */
  ok: boolean;
  /** Final HTTP status (0 for network error / timeout). */
  status: number;
  error?: string;
  itemCount: number;
  rejectedCount: number;
  /** Validators to store for the next conditional request. */
  etag?: string;
  lastModified?: string;
  durationMs: number;
  notModified: boolean;
  attempts: number;
  format?: FeedFormat | "unknown";
  fetchedAt: string;
}

export interface FetchFeedsResult {
  items: RawNewsItem[];
  rejected: RejectedItem[];
  results: FeedFetchResult[];
}

/* --------------------------------------------------------------- classify */

export interface CategoryMatch {
  category: NewsCategory;
  /** Keywords (as written in the rule list) that matched the text. */
  keywords: string[];
  /** "keyword": found in title/summary; "feed_default": category of the feed itself. */
  source: "keyword" | "feed_default";
}

export interface DirectoryEntry {
  ticker: string;
  name: string;
  cik: string | number | null;
}

export interface EntityMatch {
  ticker: string;
  name: string;
  cik: string | number | null;
  /** Human-readable evidence, e.g. `name "Apple" in title`. */
  evidence: string[];
}

/* ---------------------------------------------------------------- cluster */

/** An item after enrichment; categories/companies are optional so raw items cluster too. */
export type ClusterInput = RawNewsItem & {
  categories?: NewsCategory[];
  /** Tickers linked to the item. */
  companies?: string[];
};

export interface StoryItem {
  feedId: string;
  sourceName: string;
  publisher: string;
  sourceKind: FeedKind;
  title: string;
  url: string;
  publishedAt: string | null;
  contentHash: string;
  language: string;
  /** How the item joined the story. "seed" = the earliest item. */
  matchedBy: "seed" | "exact_url" | "exact_hash" | "near_title";
}

export interface Story {
  /** sha256-based id derived from the earliest item's contentHash. */
  id: string;
  headline: { title: string; url: string; feedId: string; sourceName: string; sourceKind: FeedKind };
  items: StoryItem[];
  /** Earliest publishedAt (or fetchedAt when no item has a date). */
  firstSeenAt: string;
  latestAt: string;
  categories: NewsCategory[];
  companies: string[];
  /** Number of distinct publishers. */
  sourceCount: number;
  hasOfficialSource: boolean;
  /** false when no item carried a feed date (firstSeenAt/latestAt then come from fetch times). */
  hasFeedDates: boolean;
}

export interface ClusterOptions {
  /** Jaccard threshold on normalized title tokens. Default 0.6. */
  similarity?: number;
  /** Max time distance for near-duplicates. Default 36 h. */
  windowHours?: number;
  /** Minimum informative tokens a title needs to be near-matched. Default 3. */
  minTokens?: number;
  /** Allow near-duplicate (title) merges between items of the same publisher. Default false. */
  sameSourceNearDuplicates?: boolean;
}

export interface ScoreComponent {
  name: "recency" | "sources" | "official" | "category" | "companies" | "routine";
  value: number;
  explanation: string;
}

export interface RankedStory {
  story: Story;
  score: number;
  components: ScoreComponent[];
}

export interface RankOptions {
  /** Recency half-life in hours. Default 12. */
  halfLifeHours?: number;
  /** Max points for recency. Default 40. */
  recencyMax?: number;
  /** Points per additional independent publisher. Default 8, capped by sourcesMax. */
  perExtraSource?: number;
  sourcesMax?: number;
  /** Bonus when at least one official source. Default 10. */
  officialBonus?: number;
  categoryWeights?: Partial<Record<NewsCategory, number>>;
  /** Recency cap factor for stories without any feed date (age from fetch time). Default 0.5. */
  undatedRecencyFactor?: number;
  /** Points per linked company. Default 2, capped at companiesMax (6). */
  perCompany?: number;
  companiesMax?: number;
}
