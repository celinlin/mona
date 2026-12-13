/**
 * Pure text / URL / date helpers shared by the news modules.
 * No I/O, no clock: everything is deterministic.
 */
import { createHash } from "node:crypto";
import type { DateTimezone } from "./types";

export function sha256(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

/* ------------------------------------------------------------- entities */

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", sbquo: "‚", ldquo: "“", rdquo: "”", bdquo: "„",
  hellip: "…", laquo: "«", raquo: "»", lsaquo: "‹", rsaquo: "›", bull: "•", middot: "·",
  euro: "€", pound: "£", yen: "¥", cent: "¢", copy: "©", reg: "®", trade: "™", deg: "°",
  times: "×", divide: "÷", plusmn: "±", minus: "−", percnt: "%", permil: "‰", sect: "§", para: "¶",
  agrave: "à", aacute: "á", acirc: "â", atilde: "ã", auml: "ä", aring: "å", aelig: "æ",
  ccedil: "ç", egrave: "è", eacute: "é", ecirc: "ê", euml: "ë",
  igrave: "ì", iacute: "í", icirc: "î", iuml: "ï", ntilde: "ñ",
  ograve: "ò", oacute: "ó", ocirc: "ô", otilde: "õ", ouml: "ö", oslash: "ø", oelig: "œ",
  ugrave: "ù", uacute: "ú", ucirc: "û", uuml: "ü", yacute: "ý", yuml: "ÿ", szlig: "ß",
  Agrave: "À", Aacute: "Á", Acirc: "Â", Auml: "Ä", Ccedil: "Ç", Egrave: "È", Eacute: "É",
  Ecirc: "Ê", Euml: "Ë", Icirc: "Î", Iuml: "Ï", Ocirc: "Ô", Ouml: "Ö", OElig: "Œ",
  Ugrave: "Ù", Ucirc: "Û", Uuml: "Ü", thinsp: " ", ensp: " ", emsp: " ", zwnj: "", zwj: "", shy: "",
};

function decodeOnce(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g, (m, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return m;
      try {
        return String.fromCodePoint(code);
      } catch {
        return m;
      }
    }
    return Object.prototype.hasOwnProperty.call(NAMED, body) ? NAMED[body] : m;
  });
}

/**
 * Decode HTML/XML entities. Runs at most twice to undo the double-encoding
 * some feeds use (e.g. `&amp;#039;`).
 */
export function decodeEntities(s: string): string {
  let out = decodeOnce(s);
  if (/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/.test(out)) out = decodeOnce(out);
  return out;
}

/** Strip HTML tags (and script/style content), decode entities, collapse whitespace. */
export function stripHtml(s: string): string {
  let t = decodeEntities(s);
  t = t
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|iframe)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/(p|div|li|h[1-6]|tr|blockquote)\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ");
  // Entities that were inside the HTML (e.g. &amp;nbsp; after one decode) — decode again.
  t = decodeOnce(t);
  return t.replace(/[  -​  　]/g, " ").replace(/\s+/g, " ").trim();
}

/** Truncate at a word boundary, appending "…" only when something was cut. */
export function truncateAtWord(s: string, max = 400): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  const base = lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut;
  return base.replace(/[\s,;:.\-–—]+$/u, "") + "…";
}

/** Lowercase + strip diacritics + unify apostrophes. Keeps string length semantics loose. */
export function foldText(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[’‘`´]/g, "'")
    .toLowerCase();
}

/** Strip diacritics only (keeps case). */
export function stripDiacritics(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[’‘`´]/g, "'");
}

/* ------------------------------------------------------------------ URL */

const TRACKING_PREFIXES = ["utm_", "at_", "syn-", "pk_", "mtm_", "ns_", "_hs", "hsa_", "oly_"];
const TRACKING_KEYS = new Set([
  "fbclid", "gclid", "dclid", "gclsrc", "msclkid", "yclid", "twclid", "igshid", "mc_cid", "mc_eid",
  "mkt_tok", "ocid", "cmpid", "xtor", "maca", "smid", "smtyp", "cmp", "icid", "guccounter",
  "guce_referrer", "guce_referrer_sig", "sr_share", "ito", "wt.mc_id", "wt_mc_id", "ss_campaign",
]);
/** Keys that are only tracking when their value mentions RSS/feeds (e.g. WSJ `mod=rss_markets_main`). */
const RSS_VALUE_KEYS = new Set(["mod", "src", "ref", "type", "from", "source", "feed", "cid", "partner", "origin"]);

function isTrackingParam(key: string, value: string): boolean {
  const k = key.toLowerCase();
  if (TRACKING_KEYS.has(k)) return true;
  if (TRACKING_PREFIXES.some((p) => k.startsWith(p))) return true;
  if (RSS_VALUE_KEYS.has(k) && /rss|feed|syndicat/i.test(value)) return true;
  return false;
}

/**
 * Canonicalize a feed link: resolve against `base`, http(s) only, drop
 * fragment, default port and tracking params. Returns null when invalid.
 */
export function canonicalizeUrl(raw: string, base?: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let u: URL;
  try {
    u = base ? new URL(trimmed, base) : new URL(trimmed);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (!u.hostname) return null;
  u.hash = "";
  u.hostname = u.hostname.toLowerCase();
  if ((u.protocol === "https:" && u.port === "443") || (u.protocol === "http:" && u.port === "80")) u.port = "";
  const keep: [string, string][] = [];
  for (const [k, v] of u.searchParams) if (!isTrackingParam(k, v)) keep.push([k, v]);
  if (keep.length !== [...u.searchParams].length) {
    u.search = "";
    for (const [k, v] of keep) u.searchParams.append(k, v);
  }
  let out = u.toString();
  if (out.endsWith("?")) out = out.slice(0, -1);
  return out;
}

/* ----------------------------------------------------------------- date */

const ISO_NO_TZ = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?$/;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Parse a feed date. Returns null for unparseable values (never "now").
 * Strings without a timezone (e.g. "2026-12-12 11:00:00.0") are interpreted
 * as UTC and flagged `assumed_utc` — the raw value is kept by the caller.
 */
export function parseFeedDate(raw: unknown): { iso: string; timezone: DateTimezone } | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const s = String(raw).trim();
  if (!s) return null;
  let ms: number;
  let timezone: DateTimezone = "explicit";
  const m = ISO_NO_TZ.exec(s);
  const d = DATE_ONLY.exec(s);
  if (m) {
    const frac = m[7] ? Number(("0." + m[7]).slice(0, 5)) * 1000 : 0;
    ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], m[6] ? +m[6] : 0, Math.round(frac));
    timezone = "assumed_utc";
  } else if (d) {
    ms = Date.UTC(+d[1], +d[2] - 1, +d[3]);
    timezone = "assumed_utc";
  } else {
    // RFC 822 / RFC 3339 with zone. Normalise a few feed quirks first.
    const cleaned = s
      .replace(/\s+Z$/, " GMT")
      .replace(/\bUT\b/, "GMT")
      .replace(/^(\w{3}),(\S)/, "$1, $2");
    // Reject zone-less RFC 822 strings: Date.parse would use the host's local zone.
    const hasZone = /(Z|GMT|UTC|[+-]\d{2}:?\d{2}|\b[ECMP][SD]T)\s*$/i.test(cleaned);
    ms = Date.parse(cleaned);
    if (!hasZone && Number.isFinite(ms)) {
      const asUtc = Date.parse(cleaned + " GMT");
      if (Number.isFinite(asUtc)) {
        ms = asUtc;
        timezone = "assumed_utc";
      }
    }
  }
  if (!Number.isFinite(ms)) return null;
  const year = new Date(ms).getUTCFullYear();
  if (year < 1990 || year > 2200) return null;
  return { iso: new Date(ms).toISOString(), timezone };
}
