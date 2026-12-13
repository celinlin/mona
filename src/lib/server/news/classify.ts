/**
 * Deterministic (no LLM) FR + EN keyword classification and company linking.
 *
 * Every output carries its evidence (matched keywords / matched strings) so
 * the UI can explain *why* an item got a label. Nothing is inferred beyond
 * literal matches in the feed-provided title and summary.
 */
import type { CategoryMatch, DirectoryEntry, EntityMatch, FeedDef, NewsCategory } from "./types";
import { NEWS_CATEGORIES } from "./types";
import { foldText, stripDiacritics } from "./text";

/* ------------------------------------------------------------ keywords */

/**
 * Keyword rules. Conventions:
 *  - matching is on word boundaries, diacritic-insensitive;
 *  - a keyword containing an uppercase letter is matched CASE-SENSITIVELY
 *    (acronyms: "AI", "IA", "US", "Fed", "SEC" …) to avoid "us"/"ai" noise;
 *  - a trailing "*" means prefix match ("semiconductor*").
 */
export const CATEGORY_KEYWORDS: Record<NewsCategory, readonly string[]> = {
  markets: [
    "stock market", "stock markets", "stocks", "equities", "equity market*", "shares", "Wall Street", "Nasdaq",
    "S&P 500", "Dow Jones", "Dow", "FTSE", "DAX", "CAC 40", "Stoxx", "Nikkei 225", "Hang Seng", "bond market*",
    "bond yield*", "Treasury yield*", "yields", "sell-off", "selloff", "rally", "bear market", "bull market",
    "volatility", "VIX", "forex", "currency market*", "index fund*", "ETF", "ETFs", "investors",
    "bourse", "marches financiers", "marche boursier", "indices boursiers", "taux obligataire*", "obligations",
    "seance", "investisseurs", "valeurs",
  ],
  companies: [
    "merger", "mergers", "acquisition", "acquisitions", "acquire*", "takeover", "buyout", "chief executive", "CEO",
    "IPO", "initial public offering", "buyback", "share repurchase*", "layoff*", "job cuts", "spin-off", "spinoff",
    "board of directors", "shareholder*", "rachat", "fusion", "fusions", "OPA", "introduction en Bourse", "PDG",
    "directeur general", "licenciement*", "plan social", "actionnaire*", "entreprise*", "groupe",
  ],
  economy: [
    "economy", "economic", "economies", "inflation", "GDP", "gross domestic product", "recession", "unemployment",
    "jobless", "payrolls", "jobs report", "consumer prices", "CPI", "PCE", "PMI", "retail sales", "growth",
    "trade deficit", "budget deficit", "public debt", "wages", "consumer spending", "industrial production",
    "personal income", "housing starts",
    "economie", "economique*", "PIB", "croissance", "chomage", "recession", "prix a la consommation", "conjoncture",
    "deficit", "dette publique", "pouvoir d'achat", "emploi", "salaires", "consommation des menages",
    "production industrielle",
  ],
  technology: [
    "technology", "tech", "software", "semiconductor*", "chipmaker*", "chips", "cloud computing", "data center*",
    "datacenter*", "cybersecurity", "cyberattack*", "cyber attack*", "data breach", "hack", "hackers",
    "smartphone*", "quantum computing", "5G", "technologie*", "technologique*", "logiciel*", "semi-conducteur*",
    "puce*", "cyberattaque*", "piratage*", "numerique", "informatique",
  ],
  ai: [
    "artificial intelligence", "AI", "generative AI", "GenAI", "machine learning", "large language model*", "LLM",
    "LLMs", "chatbot*", "ChatGPT", "OpenAI", "Anthropic", "deep learning", "intelligence artificielle", "IA",
    "IA generative",
  ],
  energy: [
    "oil", "crude", "Brent", "WTI", "OPEC", "OPEC+", "natural gas", "LNG", "energy", "electricity", "power prices",
    "renewable*", "solar", "wind power", "wind farm*", "nuclear power", "nuclear plant*", "refiner*", "barrel*",
    "petrole", "gaz", "gaz naturel", "energie*", "energetique*", "electricite", "nucleaire", "renouvelable*",
    "baril", "barils", "OPEP", "carburant*",
  ],
  finance: [
    "bank", "banks", "banking", "banker*", "lender*", "insurer*", "insurance", "reinsurance", "asset manager*",
    "hedge fund*", "private equity", "private credit", "credit", "loan*", "mortgage*", "fintech*", "payments",
    "savings", "pension fund*", "liquidity",
    "banque*", "bancaire*", "assureur*", "assurance*", "credit", "pret*", "epargne", "gestionnaire d'actifs",
    "fonds", "fonds de pension", "liquidite",
  ],
  europe: [
    "Europe", "European", "EU", "euro area", "eurozone", "euro zone", "Brussels", "Germany", "German", "France",
    "French", "Italy", "Italian", "Spain", "Spanish", "Netherlands", "Dutch", "UK", "Britain", "British",
    "London", "ECB", "European Commission", "Basel",
    "UE", "zone euro", "Bruxelles", "Allemagne", "allemand*", "francais*", "Italie", "Espagne", "Royaume-Uni",
    "europeen*", "BCE", "Commission europeenne",
  ],
  us: [
    "United States", "U.S.", "US", "USA", "America", "American", "Americans", "Washington", "Fed",
    "Federal Reserve", "Wall Street", "White House", "Congress", "Senate", "SEC", "Treasury Department",
    "Etats-Unis", "americain*", "Maison Blanche", "Congres", "Reserve federale",
  ],
  asia: [
    "Asia", "Asian", "China", "Chinese", "Japan", "Japanese", "India", "Indian", "Korea", "Korean", "Taiwan",
    "Taiwanese", "Hong Kong", "Singapore", "Beijing", "Tokyo", "Shanghai", "Shenzhen", "Seoul", "Indonesia",
    "Vietnam", "Thailand", "Bangkok", "yuan", "renminbi", "yen", "Nikkei",
    "Asie", "asiatique*", "Chine", "chinois*", "Japon", "japonais*", "Inde", "indien*", "Coree", "coreen*",
    "Pekin", "Singapour", "Thailande",
  ],
  crypto: [
    "crypto", "cryptocurrency", "cryptocurrencies", "cryptoasset*", "crypto-asset*", "crypto asset*", "bitcoin*",
    "ether", "ethereum", "stablecoin*", "blockchain*", "digital asset*", "DeFi", "tokenisation", "tokenization",
    "cryptomonnaie*", "crypto-monnaie*", "crypto-actif*", "cryptoactif*",
  ],
  central_banks: [
    "central bank*", "Federal Reserve", "Fed", "FOMC", "ECB", "Bank of England", "BoE", "Bank of Japan", "BoJ",
    "PBOC", "People's Bank of China", "Swiss National Bank", "SNB", "BIS", "Basel Committee", "monetary policy",
    "interest rate*", "rate cut*", "rate hike*", "policy rate*", "quantitative easing", "quantitative tightening",
    "Lagarde", "Powell", "Bailey", "Ueda",
    "banque centrale", "banques centrales", "BCE", "Banque de France", "Reserve federale", "politique monetaire",
    "taux directeur*", "taux d'interet", "baisse des taux", "hausse des taux",
  ],
  earnings: [
    "earnings", "quarterly results", "quarterly profit*", "quarterly revenue*", "first-quarter", "second-quarter",
    "third-quarter", "fourth-quarter", "first quarter", "second quarter", "third quarter", "fourth quarter",
    "profit", "profits", "net income", "revenue", "revenues", "EPS", "earnings per share", "guidance",
    "beat estimates", "missed estimates", "profit warning", "annual results", "full-year results",
    "resultats", "resultat net", "benefice*", "chiffre d'affaires", "trimestre*", "trimestriel*", "semestriel*",
    "resultats annuels", "avertissement sur resultats",
  ],
  regulation: [
    "regulator*", "regulation*", "regulatory", "SEC", "AMF", "ESMA", "EBA", "FCA", "PRA", "CFTC", "FINRA",
    "antitrust", "competition authority", "fined", "fines", "penalty", "penalties", "enforcement", "compliance",
    "lawsuit*", "sued", "settlement", "settles", "legislation", "bill", "directive", "supervisor*", "supervision",
    "prudential", "Basel III", "MiCA", "DORA", "consultation",
    "regulateur*", "reglementation*", "reglementaire*", "autorite*", "amende*", "sanctionne*", "Commission des sanctions",
    "legislation", "loi", "projet de loi", "directive europeenne", "superviseur*", "surveillance", "prudentiel*",
  ],
  geopolitics: [
    "war", "wars", "sanction", "sanctions", "Ukraine", "Ukrainian", "Russia", "Russian", "Iran", "Iranian", "Israel",
    "Gaza", "Middle East", "Taiwan Strait", "trade war", "tariff*", "NATO", "geopolitic*", "conflict", "military",
    "missile*", "ceasefire", "embargo", "export controls", "OFAC",
    "guerre", "Russie", "russe*", "conflit*", "OTAN", "droits de douane", "Moyen-Orient", "geopolitique*",
    "cessez-le-feu", "militaire*",
  ],
};

interface CompiledKeyword {
  keyword: string;
  re: RegExp;
  caseSensitive: boolean;
}

const B_START = "(?<![\\p{L}\\p{N}])";
const B_END = "(?![\\p{L}\\p{N}])";

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compileKeyword(keyword: string): CompiledKeyword {
  const prefix = keyword.endsWith("*");
  const raw = prefix ? keyword.slice(0, -1) : keyword;
  const caseSensitive = /\p{Lu}/u.test(raw);
  const norm = caseSensitive ? stripDiacritics(raw) : foldText(raw);
  // Allow flexible whitespace / hyphen inside multi-word keywords.
  const body = escapeRe(norm).replace(/\s+/g, "[\\s\\-]+");
  // Keywords ending in a non-word char (e.g. "U.S.", "OPEC+") need no end boundary.
  const endsWord = /[\p{L}\p{N}]$/u.test(norm);
  const src = B_START + body + (prefix ? "[\\p{L}\\p{N}\\-]*" : endsWord ? B_END : "");
  return { keyword, re: new RegExp(src, "u"), caseSensitive };
}

const COMPILED: { category: NewsCategory; keywords: CompiledKeyword[] }[] = NEWS_CATEGORIES.map((c) => ({
  category: c,
  keywords: CATEGORY_KEYWORDS[c].map(compileKeyword),
}));

export interface ClassifyOptions {
  /** When given, the feed's default categories are added with source "feed_default". */
  feed?: Pick<FeedDef, "categories">;
}

/**
 * Classify an item by literal keyword matches in title + summary.
 * Returns one entry per category with the keywords that matched.
 */
export function classifyItem(
  item: { title: string; summary?: string | null },
  opts: ClassifyOptions = {},
): CategoryMatch[] {
  const text = [item.title, item.summary ?? ""].join(" \n ");
  const cased = stripDiacritics(text);
  const folded = foldText(text);
  const out: CategoryMatch[] = [];
  for (const { category, keywords } of COMPILED) {
    const hits: string[] = [];
    for (const k of keywords) {
      if (k.re.test(k.caseSensitive ? cased : folded) && !hits.includes(k.keyword)) hits.push(k.keyword);
    }
    if (hits.length) out.push({ category, keywords: hits, source: "keyword" });
  }
  for (const c of opts.feed?.categories ?? []) {
    if (!out.some((m) => m.category === c)) out.push({ category: c, keywords: [], source: "feed_default" });
  }
  const order = (c: NewsCategory) => NEWS_CATEGORIES.indexOf(c);
  return out.sort((a, b) => order(a.category) - order(b.category));
}

/** Convenience: just the category ids. */
export function categoriesOf(matches: CategoryMatch[]): NewsCategory[] {
  return matches.map((m) => m.category);
}

/* -------------------------------------------------------- entity linking */

const LEGAL_SUFFIXES = new Set([
  "inc", "incorporated", "corp", "corporation", "co", "company", "companies", "ltd", "limited", "plc", "llc", "lp",
  "llp", "sa", "s.a", "se", "nv", "n.v", "ag", "spa", "s.p.a", "ab", "asa", "oyj", "bv", "gmbh", "kgaa", "holdings",
  "holding", "group", "the", "&", "and", "class", "cl", "a", "b", "c", "ordinary", "shares", "adr", "ads",
  "sca", "s.c.a",
]);

/**
 * Cleaned names that are ordinary words: matching them alone would create
 * false positives ("Target", "Block", "Gap"…). They only match through the
 * full legal name (e.g. "Target Corp") or a ticker form.
 */
const COMMON_WORDS = new Set([
  "target", "gap", "block", "match", "square", "snap", "ball", "best", "global", "general", "national", "american",
  "united", "first", "southern", "public", "energy", "digital", "delta", "progressive", "equity", "realty",
  "capital", "financial", "bank", "union", "federal", "international", "power", "data", "core", "life", "health",
  "care", "home", "air", "sun", "edge", "fox", "coin", "cars", "visa", "orange", "total", "carrier", "wells",
  "chase", "state", "street", "booking", "northern", "western", "eastern", "central", "pacific", "atlantic",
  "news", "trade", "market", "markets", "price", "insight", "fortune", "genesis", "pioneer", "liberty", "frontier",
  "compass", "unity", "matrix", "vista", "summit", "nexus", "atlas", "eagle", "phoenix", "crown", "lumen",
]);

function cleanCompanyName(name: string): string {
  let s = stripDiacritics(name)
    .replace(/\/[A-Za-z]{2,3}\/?/g, " ") // EDGAR state tags like "/DE/"
    .replace(/\([^)]*\)/g, " ")
    .replace(/[,]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  let tokens = s.split(" ");
  // Strip legal suffixes from the end, and a leading "The".
  while (tokens.length > 1 && LEGAL_SUFFIXES.has(tokens[tokens.length - 1].toLowerCase().replace(/\.$/, ""))) tokens.pop();
  if (tokens.length > 1 && tokens[0].toLowerCase() === "the") tokens = tokens.slice(1);
  s = tokens.join(" ").replace(/[.\s]+$/, "");
  return s;
}

/** EDGAR names are often ALL CAPS; we match case-insensitively but require a capital first letter in text. */
interface CompiledEntity {
  entry: DirectoryEntry;
  ticker: string;
  cleaned: string;
  /** Regexes that count as a name mention. "upper": must be written in capitals (short names). */
  nameRes: { label: string; re: RegExp; mode: "capital" | "upper" }[];
}

interface CompiledDirectory {
  byFirstToken: Map<string, CompiledEntity[]>;
  byTicker: Map<string, CompiledEntity>;
}

const directoryCache = new WeakMap<readonly DirectoryEntry[], CompiledDirectory>();

function normTicker(t: string): string {
  return t.trim().toUpperCase().replace(/-/g, ".");
}

function nameRegex(name: string): RegExp {
  const body = escapeRe(name).replace(/\s+/g, "\\s+");
  const tail = /[\p{L}\p{N}]$/u.test(name) ? B_END : "";
  return new RegExp(B_START + body + tail, "giu");
}

function compileDirectory(directory: readonly DirectoryEntry[]): CompiledDirectory {
  const cached = directoryCache.get(directory);
  if (cached) return cached;
  const byFirstToken = new Map<string, CompiledEntity[]>();
  const byTicker = new Map<string, CompiledEntity>();
  for (const entry of directory) {
    if (!entry?.name || !entry.ticker) continue;
    const cleaned = cleanCompanyName(entry.name);
    const ce: CompiledEntity = { entry, ticker: normTicker(entry.ticker), cleaned, nameRes: [] };
    const lowered = cleaned.toLowerCase();
    const singleWord = !cleaned.includes(" ");
    const isCommon = singleWord && COMMON_WORDS.has(lowered);
    if (cleaned.length >= 3 && !isCommon) {
      ce.nameRes.push({ label: cleaned, re: nameRegex(cleaned), mode: cleaned.length <= 3 ? "upper" : "capital" });
    }
    // The full legal name (e.g. "Target Corp") is always an acceptable mention.
    const full = stripDiacritics(entry.name).replace(/\/[A-Za-z]{2,3}\/?/g, " ").replace(/[,]/g, " ").replace(/\s+/g, " ").trim().replace(/\.$/, "");
    if (full.toLowerCase() !== lowered && full.length >= 4 && full.includes(" ")) {
      ce.nameRes.push({ label: full, re: nameRegex(full), mode: "capital" });
    }
    if (ce.nameRes.length) {
      const first = foldText(ce.nameRes[0].label.split(" ")[0]);
      const keys = new Set([first, foldText(full.split(" ")[0])]);
      for (const k of keys) {
        const list = byFirstToken.get(k) ?? [];
        list.push(ce);
        byFirstToken.set(k, list);
      }
    }
    if (!byTicker.has(ce.ticker)) byTicker.set(ce.ticker, ce);
  }
  const compiled = { byFirstToken, byTicker };
  directoryCache.set(directory, compiled);
  return compiled;
}

const EXCHANGES =
  "NASDAQ|Nasdaq|NYSE(?:\\s+American|\\s+Arca|\\s+MKT)?|AMEX|NYSEAMERICAN|OTC(?:QX|QB)?|CBOE|BATS|TSX(?:V)?|LSE|LON|ASX|HKEX|SEHK|TYO|TSE|Euronext(?:\\s+(?:Paris|Amsterdam|Brussels|Lisbon|Milan))?|EPA|ETR|XETRA|FRA|SIX|BME|BIT";
const EXCHANGE_TICKER_RE = new RegExp(`\\((?:${EXCHANGES})\\s*:\\s*([A-Z][A-Z0-9]{0,6}(?:[.\\-][A-Z0-9]{1,3})?)\\)`, "g");
const CASHTAG_RE = /(?<![\p{L}\p{N}$])\$([A-Z]{1,6}(?:\.[A-Z]{1,2})?)(?![\p{L}\p{N}])/gu;

/**
 * Link companies mentioned in an item to a directory of {ticker, name, cik}.
 *
 *  - Names: cleaned legal name (suffixes like Inc/Corp/SA removed) matched on
 *    word boundaries, capitalised in the text; names that are ordinary words
 *    ("Target", "Gap") only match through their full legal name.
 *  - Tickers: ONLY in explicit forms "(NASDAQ: NVDA)" / "(Euronext Paris: MC)"
 *    or cashtags "$NVDA". A bare "IT", "ALL" or "A" in text never matches.
 */
export function linkEntities(
  item: { title: string; summary?: string | null },
  directory: readonly DirectoryEntry[],
): EntityMatch[] {
  const dir = compileDirectory(directory);
  const found = new Map<string, EntityMatch>();
  const add = (ce: CompiledEntity, ev: string) => {
    const key = ce.ticker;
    const m = found.get(key) ?? { ticker: ce.entry.ticker, name: ce.entry.name, cik: ce.entry.cik ?? null, evidence: [] };
    if (!m.evidence.includes(ev)) m.evidence.push(ev);
    found.set(key, m);
  };

  const fields: [string, string][] = [["title", item.title]];
  if (item.summary) fields.push(["summary", item.summary]);

  for (const [field, raw] of fields) {
    const text = stripDiacritics(raw);

    // 1) explicit ticker forms
    for (const m of text.matchAll(EXCHANGE_TICKER_RE)) {
      const ce = dir.byTicker.get(normTicker(m[1]));
      if (ce) add(ce, `ticker "${m[0]}" in ${field}`);
    }
    for (const m of text.matchAll(CASHTAG_RE)) {
      const ce = dir.byTicker.get(normTicker(m[1]));
      if (ce) add(ce, `cashtag "${m[0]}" in ${field}`);
    }

    // 2) names — only check candidates whose first token appears in the text
    const tokens = new Set(foldText(text).split(/[^\p{L}\p{N}&]+/u).filter(Boolean));
    const candidates = new Set<CompiledEntity>();
    for (const t of tokens) for (const ce of dir.byFirstToken.get(t) ?? []) candidates.add(ce);
    for (const ce of candidates) {
      for (const nr of ce.nameRes) {
        nr.re.lastIndex = 0;
        for (const m of text.matchAll(nr.re)) {
          const s = m[0];
          // Require a capitalised mention ("Apple", "APPLE"), not "apple";
          // very short names (<= 3 chars) must be fully upper-case ("AMD").
          if (!/^\p{Lu}/u.test(s)) continue;
          if (nr.mode === "upper" && s !== s.toUpperCase()) continue;
          add(ce, `name "${s}" in ${field}`);
          break;
        }
      }
    }
  }
  return [...found.values()];
}
