/**
 * Feed parsing (RSS 2.0, RSS 1.0/RDF, Atom 1.0) with fast-xml-parser.
 *
 * Pure: no I/O, no clock (fetchedAt is supplied by the caller). Only data the
 * feed provides is kept; nothing is inferred or generated.
 */
import { XMLParser } from "fast-xml-parser";
import type { FeedDef, FeedFormat, ParseResult, RawNewsItem, RejectedItem } from "./types";
import { canonicalizeUrl, decodeEntities, foldText, parseFeedDate, sha256, stripHtml, truncateAtWord } from "./text";

export const SUMMARY_MAX_CHARS = 400;

const ARRAY_TAGS = new Set([
  "item",
  "rss:item",
  "entry",
  "atom:entry",
  "link",
  "atom:link",
  "category",
  "dc:subject",
  "author",
  "dc:creator",
]);

function makeParser(): XMLParser {
  return new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    textNodeName: "#text",
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: true,
    processEntities: true,
    ignoreDeclaration: true,
    ignorePiTags: true,
    isArray: (name: string, _jpath: unknown, _leaf: boolean, isAttribute: boolean) =>
      !isAttribute && ARRAY_TAGS.has(name),
    // Atom text constructs may be type="xhtml" (mixed content): keep them raw so
    // word order survives; they are HTML-stripped afterwards.
    stopNodes: ["feed.entry.title", "feed.entry.summary", "feed.entry.content"],
  });
}

type Node = Record<string, unknown>;

function isNode(v: unknown): v is Node {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function asArray(v: unknown): unknown[] {
  if (v === undefined || v === null) return [];
  return Array.isArray(v) ? v : [v];
}

/** Concatenate all text inside a node (handles CDATA-merged text, Atom xhtml content). */
function deepText(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "string") return v.includes("<![CDATA[") ? v.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1") : v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.map(deepText).filter(Boolean).join(" ");
  if (isNode(v)) {
    const parts: string[] = [];
    for (const [k, val] of Object.entries(v)) {
      if (k.startsWith("@_")) continue;
      const t = deepText(val);
      if (t) parts.push(t);
    }
    return parts.join(" ");
  }
  return "";
}

/** First non-empty text of a possibly repeated element. */
function firstText(v: unknown): string | null {
  for (const el of asArray(v)) {
    const t = deepText(el).trim();
    if (t) return t;
  }
  return null;
}

function pick(node: Node, ...keys: string[]): unknown {
  for (const k of keys) if (node[k] !== undefined && node[k] !== null && node[k] !== "") return node[k];
  return undefined;
}

function attr(v: unknown, name: string): string | null {
  if (!isNode(v)) return null;
  const a = v[`@_${name}`];
  return typeof a === "string" && a.trim() ? a.trim() : null;
}

function cleanInline(s: string | null): string | null {
  if (s === null) return null;
  const t = stripHtml(s);
  return t ? t : null;
}

function primaryLanguage(s: string | null | undefined): string | null {
  if (!s) return null;
  const m = /^([a-zA-Z]{2,3})(?:[-_]|$)/.exec(s.trim());
  return m ? m[1].toLowerCase() : null;
}

/** RSS <author> is "email (Name)" per spec; keep the name if given, else the raw value. */
function cleanAuthor(raw: string | null): string | null {
  if (!raw) return null;
  const t = stripHtml(raw);
  if (!t) return null;
  const m = /^\S+@\S+\s*\(([^)]+)\)$/.exec(t);
  return (m ? m[1].trim() : t) || null;
}

export function normalizeTitleForHash(title: string): string {
  return foldText(title).replace(/\s+/g, " ").trim();
}

export function computeContentHash(title: string, url: string): string {
  return sha256(normalizeTitleForHash(title) + "\n" + url);
}

/* ----------------------------------------------------------- extraction */

interface Extracted {
  guid: string | null;
  titleRaw: string | null;
  linkRaw: string | null;
  dateRaw: string | null;
  updatedRaw: string | null;
  summaryRaw: string | null;
  authorRaw: string | null;
  categories: string[];
  language: string | null;
}

function categoriesOf(node: Node): string[] {
  const out: string[] = [];
  for (const c of [...asArray(node.category), ...asArray(node["dc:subject"])]) {
    const t = attr(c, "term") ?? attr(c, "label") ?? deepText(c).trim();
    if (t) {
      const clean = stripHtml(t);
      if (clean && !out.includes(clean)) out.push(clean);
    }
  }
  return out;
}

function extractRss(item: Node, format: "rss2" | "rss1"): Extracted {
  // <link> text; ignore atom-style <link href> objects unless nothing else exists.
  let linkRaw: string | null = null;
  for (const l of asArray(item.link)) {
    const t = typeof l === "string" ? l : isNode(l) ? (typeof l["#text"] === "string" ? l["#text"] : null) : null;
    if (t && t.trim()) {
      linkRaw = t.trim();
      break;
    }
  }
  const guidNode = item.guid;
  const guidText = firstText(guidNode);
  const about = attr(item, "rdf:about");
  if (!linkRaw) {
    for (const l of [...asArray(item.link), ...asArray(item["atom:link"])]) {
      const href = attr(l, "href");
      const rel = attr(l, "rel");
      if (href && (!rel || rel === "alternate")) {
        linkRaw = href;
        break;
      }
    }
  }
  if (!linkRaw && guidText && attr(guidNode, "isPermaLink") !== "false" && /^https?:\/\//i.test(guidText)) {
    linkRaw = guidText; // RSS 2.0: guid is a permalink unless isPermaLink="false".
  }
  if (!linkRaw && format === "rss1" && about && /^https?:\/\//i.test(about)) linkRaw = about;

  const authors = [...asArray(item["dc:creator"]), ...asArray(item.author)]
    .map((a) => deepText(a).trim())
    .filter(Boolean);

  return {
    guid: guidText ?? about ?? null,
    titleRaw: firstText(item.title) ?? firstText(item["dc:title"]),
    linkRaw,
    dateRaw: firstText(pick(item, "pubDate", "dc:date", "published", "dcterms:issued", "atom:published")),
    updatedRaw: firstText(pick(item, "atom:updated", "updated", "dcterms:modified")),
    summaryRaw: firstText(pick(item, "description", "dc:description")),
    authorRaw: authors.length ? authors[0] : null,
    categories: categoriesOf(item),
    language: firstText(item["dc:language"]),
  };
}

function extractAtom(entry: Node): Extracted {
  let linkRaw: string | null = null;
  let fallback: string | null = null;
  for (const l of [...asArray(entry.link), ...asArray(entry["atom:link"])]) {
    const href = attr(l, "href") ?? (typeof l === "string" ? l.trim() : null);
    if (!href) continue;
    const rel = attr(l, "rel") ?? "alternate";
    const type = attr(l, "type");
    if (rel === "alternate" && (!type || /html/i.test(type))) {
      linkRaw = href;
      break;
    }
    if (rel === "alternate" && !fallback) fallback = href;
  }
  linkRaw = linkRaw ?? fallback;
  const authors = asArray(entry.author)
    .map((a) => (isNode(a) ? firstText(a.name) : deepText(a).trim()))
    .filter((x): x is string => !!x);
  const published = firstText(entry.published) ?? firstText(entry["dc:date"]);
  const updated = firstText(entry.updated);
  return {
    guid: firstText(entry.id),
    titleRaw: firstText(entry.title),
    linkRaw,
    dateRaw: published ?? updated,
    updatedRaw: updated,
    summaryRaw: firstText(entry.summary),
    authorRaw: authors.length ? authors.join(", ") : null,
    categories: categoriesOf(entry),
    language: attr(entry, "xml:lang"),
  };
}

/* ----------------------------------------------------------------- main */

/**
 * Parse an RSS 2.0 / RSS 1.0 (RDF) / Atom document.
 *
 * Never throws: a non-feed document yields `{ format: "unknown", error }`.
 * Items without a title or a usable http(s) link are returned in `rejected`.
 */
export function parseFeed(xml: string, feed: FeedDef, fetchedAt: string): ParseResult {
  let doc: Node;
  try {
    const parsed: unknown = makeParser().parse(xml);
    if (!isNode(parsed)) return { format: "unknown", items: [], rejected: [], error: "empty document" };
    doc = parsed;
  } catch (e) {
    return { format: "unknown", items: [], rejected: [], error: `XML parse error: ${(e as Error).message}` };
  }

  let format: FeedFormat;
  let rawItems: unknown[];
  let channelLang: string | null = null;
  let base = feed.url;

  const rss = doc.rss;
  const rdf = doc["rdf:RDF"] ?? doc.RDF;
  const atom = doc.feed ?? doc["atom:feed"];
  if (isNode(rss)) {
    format = "rss2";
    const channel = isNode(rss.channel) ? rss.channel : asArray(rss.channel).find(isNode);
    rawItems = channel ? asArray(channel.item) : [];
    if (channel) channelLang = firstText(channel.language) ?? firstText(channel["dc:language"]);
  } else if (isNode(rdf)) {
    format = "rss1";
    rawItems = [...asArray(rdf.item), ...asArray(rdf["rss:item"])];
    const channel = isNode(rdf.channel) ? rdf.channel : isNode(rdf["rss:channel"]) ? rdf["rss:channel"] : null;
    if (channel) channelLang = firstText(channel["dc:language"]);
  } else if (isNode(atom)) {
    format = "atom";
    rawItems = [...asArray(atom.entry), ...asArray(atom["atom:entry"])];
    channelLang = attr(atom, "xml:lang");
    const xmlBase = attr(atom, "xml:base");
    if (xmlBase) base = canonicalizeUrl(xmlBase, feed.url) ?? feed.url;
  } else {
    const roots = Object.keys(doc).filter((k) => !k.startsWith("?"));
    return {
      format: "unknown",
      items: [],
      rejected: [],
      error: `not an RSS/Atom document (root: ${roots.join(",") || "none"})`,
    };
  }

  const items: RawNewsItem[] = [];
  const rejected: RejectedItem[] = [];

  for (const raw of rawItems) {
    if (!isNode(raw)) continue;
    const x = format === "atom" ? extractAtom(raw) : extractRss(raw, format);
    const title = cleanInline(x.titleRaw);
    const guid = x.guid ? decodeEntities(x.guid).trim() || null : null;
    const linkText = x.linkRaw ? decodeEntities(x.linkRaw).trim() : null;

    if (!title) {
      rejected.push({ feedId: feed.id, reason: "missing_title", title: null, url: linkText, guid });
      continue;
    }
    if (!linkText) {
      rejected.push({ feedId: feed.id, reason: "missing_url", title, url: null, guid });
      continue;
    }
    const url = canonicalizeUrl(linkText, base);
    if (!url) {
      rejected.push({ feedId: feed.id, reason: "invalid_url", title, url: linkText, guid });
      continue;
    }

    const date = parseFeedDate(x.dateRaw);
    const updated = parseFeedDate(x.updatedRaw);

    let summary: string | null = null;
    if (x.summaryRaw) {
      const s = stripHtml(x.summaryRaw);
      // A description that only repeats the title adds nothing; keep null.
      if (s && normalizeTitleForHash(s) !== normalizeTitleForHash(title)) summary = truncateAtWord(s, SUMMARY_MAX_CHARS);
    }

    items.push({
      guid,
      title,
      url,
      publishedAt: date?.iso ?? null,
      publishedAtRaw: x.dateRaw ?? null,
      publishedAtTimezone: date?.timezone ?? null,
      updatedAt: updated?.iso ?? null,
      summary,
      author: cleanAuthor(x.authorRaw),
      feedCategories: x.categories,
      feedId: feed.id,
      sourceName: feed.name,
      publisher: feed.publisher,
      sourceKind: feed.kind,
      language: primaryLanguage(x.language) ?? primaryLanguage(channelLang) ?? feed.language,
      fetchedAt,
      contentHash: computeContentHash(title, url),
    });
  }

  return { format, items, rejected };
}
