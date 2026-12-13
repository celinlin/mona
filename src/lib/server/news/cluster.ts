/**
 * Deduplication, story clustering and transparent ranking. Pure functions.
 *
 * Exact duplicates: same canonical URL or same contentHash.
 * Near duplicates: Jaccard similarity of normalized title word-shingles
 * >= threshold AND publication times within the window (default 36 h).
 */
import type {
  ClusterInput,
  ClusterOptions,
  NewsCategory,
  RankedStory,
  RankOptions,
  ScoreComponent,
  Story,
  StoryItem,
} from "./types";
import { NEWS_CATEGORIES } from "./types";
import { foldText, sha256 } from "./text";

/* -------------------------------------------------------------- tokens */

const STOPWORDS = new Set(
  (
    // EN
    "a an the and or but of to in on at for from by with as is are was were be been being it its this that these those " +
    "after before over under into about amid against than then so not no yes will would can could may might must shall " +
    "should has have had do does did says said say new more most less up down out off per via vs his her their our your " +
    "he she they we you i what who why how when where which while just also again still s " +
    // FR
    "le la les l un une des du de d et ou mais a au aux en dans sur sous par pour avec sans ce cet cette ces se sa son ses " +
    "leur leurs qui que qu quoi dont ou est sont etait ete etre a ont avait fait plus moins pas ne n y il elle ils elles on " +
    "nous vous je tu apres avant selon face entre chez lors depuis encore aussi tres deja"
  ).split(/\s+/),
);

/** Normalized informative title tokens (diacritics folded, stopwords dropped, naive plural strip). */
export function titleTokens(title: string): string[] {
  return foldText(title)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter((t) => t && !STOPWORDS.has(t))
    .map((t) => (t.length > 3 && t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t));
}

/** Word shingles of size k (k=1: token set). */
export function shingles(tokens: string[], k = 1): Set<string> {
  const out = new Set<string>();
  if (k <= 1) {
    for (const t of tokens) out.add(t);
    return out;
  }
  for (let i = 0; i + k <= tokens.length; i++) out.add(tokens.slice(i, i + k).join(" "));
  return out;
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 0;
  let inter = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const x of small) if (large.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/** Title similarity used by clustering (Jaccard of 1-shingles). */
export function titleSimilarity(a: string, b: string): number {
  return jaccard(shingles(titleTokens(a)), shingles(titleTokens(b)));
}

function numericTokens(s: Set<string>): Set<string> {
  const out = new Set<string>();
  for (const t of s) if (/\d/.test(t)) out.add(t);
  return out;
}

/** Both titles carry numbers and each has one the other lacks (dates, amounts) → different facts. */
function numbersConflict(a: Set<string>, b: Set<string>): boolean {
  if (!a.size || !b.size) return false;
  let aOnly = false;
  let bOnly = false;
  for (const x of a) if (!b.has(x)) aOnly = true;
  for (const x of b) if (!a.has(x)) bOnly = true;
  return aOnly && bOnly;
}

/* ----------------------------------------------------------- union-find */

class DSU {
  private p: number[];
  constructor(n: number) {
    this.p = Array.from({ length: n }, (_, i) => i);
  }
  find(x: number): number {
    while (this.p[x] !== x) {
      this.p[x] = this.p[this.p[x]];
      x = this.p[x];
    }
    return x;
  }
  union(a: number, b: number) {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.p[Math.max(ra, rb)] = Math.min(ra, rb);
  }
}

/* -------------------------------------------------------------- cluster */

const HOUR = 3_600_000;

function itemTime(it: ClusterInput): number {
  const t = Date.parse(it.publishedAt ?? it.fetchedAt);
  return Number.isFinite(t) ? t : 0;
}

function datedTime(it: ClusterInput): number | null {
  if (!it.publishedAt) return null;
  const t = Date.parse(it.publishedAt);
  return Number.isFinite(t) ? t : null;
}

/** Order by earliest feed date (undated last), then contentHash for stability. */
function chronological(a: ClusterInput, b: ClusterInput): number {
  const ta = datedTime(a);
  const tb = datedTime(b);
  if (ta !== null && tb !== null && ta !== tb) return ta - tb;
  if (ta === null && tb !== null) return 1;
  if (tb === null && ta !== null) return -1;
  if (ta === null && tb === null) {
    const fa = itemTime(a);
    const fb = itemTime(b);
    if (fa !== fb) return fa - fb;
  }
  return a.contentHash < b.contentHash ? -1 : a.contentHash > b.contentHash ? 1 : 0;
}

/**
 * Group items into stories.
 *
 * Near-duplicate merging requires two different publishers (unless
 * `sameSourceNearDuplicates`) and no conflicting numbers in the titles.
 * Time proximity uses publishedAt, falling back to fetchedAt for undated
 * items (only for the proximity test — fetch time is never stored as a
 * publication date). Merging is transitive (union-find).
 */
export function clusterItems(items: readonly ClusterInput[], opts: ClusterOptions = {}): Story[] {
  const threshold = opts.similarity ?? 0.6;
  const windowMs = (opts.windowHours ?? 36) * HOUR;
  const minTokens = opts.minTokens ?? 3;
  const n = items.length;
  const dsu = new DSU(n);

  // 1) exact duplicates
  const byUrl = new Map<string, number>();
  const byHash = new Map<string, number>();
  items.forEach((it, i) => {
    const u = byUrl.get(it.url);
    if (u !== undefined) dsu.union(u, i);
    else byUrl.set(it.url, i);
    const h = byHash.get(it.contentHash);
    if (h !== undefined) dsu.union(h, i);
    else byHash.set(it.contentHash, i);
  });

  // 2) near duplicates via an inverted index on title tokens
  const sh = items.map((it) => shingles(titleTokens(it.title)));
  const times = items.map(itemTime);
  const nums = sh.map(numericTokens);
  const sameSourceNear = opts.sameSourceNearDuplicates ?? false;
  const index = new Map<string, number[]>();
  sh.forEach((s, i) => {
    if (s.size < minTokens) return;
    for (const t of s) {
      const list = index.get(t) ?? [];
      list.push(i);
      index.set(t, list);
    }
  });
  for (let i = 0; i < n; i++) {
    if (sh[i].size < minTokens) continue;
    const seen = new Set<number>();
    for (const t of sh[i]) {
      for (const j of index.get(t) ?? []) {
        if (j <= i || seen.has(j)) continue;
        seen.add(j);
        if (Math.abs(times[i] - times[j]) > windowMs) continue;
        // Same publisher: near-identical titles are usually a templated series
        // ("Market Notice 21 Sept" / "22 Sept"), not one story told twice.
        if (!sameSourceNear && items[i].publisher === items[j].publisher) continue;
        if (dsu.find(i) === dsu.find(j)) continue;
        if (numbersConflict(nums[i], nums[j])) continue;
        if (jaccard(sh[i], sh[j]) >= threshold) dsu.union(i, j);
      }
    }
  }

  // 3) build stories
  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const r = dsu.find(i);
    const g = groups.get(r) ?? [];
    g.push(i);
    groups.set(r, g);
  }

  const stories: Story[] = [];
  for (const idxs of groups.values()) {
    const members = idxs.map((i) => items[i]);
    const sorted = [...members].sort(chronological);
    const seed = sorted[0];

    // Remove exact repeats of the same link from the same feed.
    const seenFeedUrl = new Set<string>();
    const unique = sorted.filter((it) => {
      const k = it.feedId + "\u0000" + it.url;
      if (seenFeedUrl.has(k)) return false;
      seenFeedUrl.add(k);
      return true;
    });

    const storyItems: StoryItem[] = unique.map((it) => {
      let matchedBy: StoryItem["matchedBy"] = "near_title";
      if (it === seed) matchedBy = "seed";
      else if (members.some((o) => o !== it && o.url === it.url)) matchedBy = "exact_url";
      else if (members.some((o) => o !== it && o.contentHash === it.contentHash)) matchedBy = "exact_hash";
      return {
        feedId: it.feedId,
        sourceName: it.sourceName,
        publisher: it.publisher,
        sourceKind: it.sourceKind,
        title: it.title,
        url: it.url,
        publishedAt: it.publishedAt,
        contentHash: it.contentHash,
        language: it.language,
        matchedBy,
      };
    });

    const headlineItem = [...unique].sort((a, b) => {
      const ka = a.sourceKind === "official" ? 0 : 1;
      const kb = b.sourceKind === "official" ? 0 : 1;
      return ka !== kb ? ka - kb : chronological(a, b);
    })[0];

    const dated = members.map(datedTime).filter((t): t is number => t !== null);
    const hasFeedDates = dated.length > 0;
    const pool = hasFeedDates ? dated : members.map(itemTime);
    const firstSeenAt = new Date(Math.min(...pool)).toISOString();
    const latestAt = new Date(Math.max(...pool)).toISOString();

    const catSet = new Set<NewsCategory>();
    const compSet = new Set<string>();
    for (const it of members) {
      for (const c of it.categories ?? []) catSet.add(c);
      for (const c of it.companies ?? []) compSet.add(c);
    }

    stories.push({
      id: sha256("story:" + seed.contentHash).slice(0, 32),
      headline: {
        title: headlineItem.title,
        url: headlineItem.url,
        feedId: headlineItem.feedId,
        sourceName: headlineItem.sourceName,
        sourceKind: headlineItem.sourceKind,
      },
      items: storyItems,
      firstSeenAt,
      latestAt,
      categories: NEWS_CATEGORIES.filter((c) => catSet.has(c)),
      companies: [...compSet].sort(),
      sourceCount: new Set(members.map((m) => m.publisher)).size,
      hasOfficialSource: members.some((m) => m.sourceKind === "official"),
      hasFeedDates,
    });
  }

  return stories.sort((a, b) => (a.latestAt < b.latestAt ? 1 : a.latestAt > b.latestAt ? -1 : a.id < b.id ? -1 : 1));
}

/* -------------------------------------------------------------- ranking */

export const DEFAULT_CATEGORY_WEIGHTS: Record<NewsCategory, number> = {
  central_banks: 8,
  earnings: 6,
  markets: 5,
  economy: 5,
  regulation: 4,
  geopolitics: 4,
  ai: 4,
  companies: 3,
  finance: 3,
  energy: 3,
  technology: 3,
  crypto: 2,
  europe: 1,
  us: 1,
  asia: 1,
};

const round2 = (x: number) => Math.round(x * 100) / 100;

/**
 * Rank stories with transparent additive rules; every component is returned
 * with a plain-language explanation.
 *
 *   score = recency + sources + official + category + companies
 *   recency  = recencyMax * 0.5^(ageHours / halfLifeHours), age from latestAt
 *              (undated stories: max is recencyMax * undatedRecencyFactor)
 *   sources  = min(sourcesMax, perExtraSource * (independent publishers - 1))
 *   official = officialBonus if any official source
 *   category = highest weight among the story's categories
 *   companies= min(companiesMax, perCompany * linked companies)
 */
export function rankStories(stories: readonly Story[], now: Date | string, opts: RankOptions = {}): RankedStory[] {
  const nowMs = typeof now === "string" ? Date.parse(now) : now.getTime();
  const halfLife = opts.halfLifeHours ?? 12;
  const recencyMax = opts.recencyMax ?? 40;
  const perExtra = opts.perExtraSource ?? 8;
  const sourcesMax = opts.sourcesMax ?? 24;
  const officialBonus = opts.officialBonus ?? 10;
  const weights = { ...DEFAULT_CATEGORY_WEIGHTS, ...(opts.categoryWeights ?? {}) };
  const undatedFactor = opts.undatedRecencyFactor ?? 0.5;
  const perCompany = opts.perCompany ?? 2;
  const companiesMax = opts.companiesMax ?? 6;

  const ranked = stories.map((story): RankedStory => {
    const components: ScoreComponent[] = [];

    const ageH = Math.max(0, (nowMs - Date.parse(story.latestAt)) / HOUR);
    // Undated stories: age is measured from fetch time, which flatters them, so cap their recency.
    const cap = story.hasFeedDates ? recencyMax : recencyMax * undatedFactor;
    const recency = cap * Math.pow(0.5, ageH / halfLife);
    components.push({
      name: "recency",
      value: round2(recency),
      explanation:
        `${ageH < 1 ? "<1" : Math.round(ageH)} h old` +
        (story.hasFeedDates ? "" : ` (no feed date: age from first fetch, capped at ${round2(cap)})`) +
        ` — halves every ${halfLife} h (max ${recencyMax})`,
    });

    const extra = Math.max(0, story.sourceCount - 1);
    const sources = Math.min(sourcesMax, perExtra * extra);
    components.push({
      name: "sources",
      value: round2(sources),
      explanation: `${story.sourceCount} independent publisher${story.sourceCount > 1 ? "s" : ""} (+${perExtra} per additional, max ${sourcesMax})`,
    });

    components.push({
      name: "official",
      value: story.hasOfficialSource ? officialBonus : 0,
      explanation: story.hasOfficialSource
        ? `official source (${story.items.filter((i) => i.sourceKind === "official").map((i) => i.sourceName).filter((v, i, a) => a.indexOf(v) === i).join(", ")})`
        : "no official source",
    });

    let best: NewsCategory | null = null;
    for (const c of story.categories) if (best === null || weights[c] > weights[best]) best = c;
    components.push({
      name: "category",
      value: best ? weights[best] : 0,
      explanation: best ? `highest-weighted category: ${best} (${weights[best]})` : "no category",
    });

    const companies = Math.min(companiesMax, perCompany * story.companies.length);
    components.push({
      name: "companies",
      value: companies,
      explanation: story.companies.length
        ? `${story.companies.length} linked compan${story.companies.length > 1 ? "ies" : "y"}: ${story.companies.join(", ")}`
        : "no linked company",
    });

    const score = round2(components.reduce((s, c) => s + c.value, 0));
    return { story, score, components };
  });

  return ranked.sort(
    (a, b) =>
      b.score - a.score ||
      (a.story.latestAt < b.story.latestAt ? 1 : a.story.latestAt > b.story.latestAt ? -1 : 0) ||
      (a.story.id < b.story.id ? -1 : 1),
  );
}
