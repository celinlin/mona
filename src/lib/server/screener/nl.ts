import "server-only";
/**
 * Deterministic French/English natural-language → screener filters (no LLM).
 * Every produced filter lists the words that triggered it, so the UI can show
 * explicit, editable criteria. Anything that cannot be computed from SEC
 * frames (market cap, valuation, sector, geography without metadata…) is
 * returned in `unsupported` with an explanation instead of being guessed.
 */
import { METRIC_BY_KEY, type MetricKey } from "./compute";
import { describeFilter, type ScreenerFilter } from "./filters";

export type NlExplanation = { filter: ScreenerFilter; description: string; triggers: string[]; rule: string; note?: string };
export type NlUnsupported = { text: string; reason: string };
export type NlCountryFilter = { in: string[]; region: string; triggers: string[]; source: "metadata" };
export type CountryMetadata = Record<string, { country?: string | null } | undefined>;

export type NlResult = {
  query: string;
  filters: ScreenerFilter[];
  /** only when the caller supplied country metadata */
  country?: NlCountryFilter;
  explanation: NlExplanation[];
  unsupported: NlUnsupported[];
  /** meaningful words that no rule interpreted */
  ignored: string[];
};

const f = (metric: MetricKey, op: ScreenerFilter["op"], value: number): ScreenerFilter => ({ metric, op, value, unit: METRIC_BY_KEY[metric].unit });

type Rule = { id: string; patterns: RegExp[]; filters: ScreenerFilter[]; group?: string; note?: string };

// Order matters: specific phrases before generic ones; matched text is consumed.
const RULES: Rule[] = [
  {
    id: "roe_high",
    patterns: [
      /forte rentabilite (du capital|des capitaux propres|des fonds propres)/,
      /rentabilite (du capital|des capitaux propres|des fonds propres) (elevee|forte)/,
      /\broe (eleve|fort)\b/,
      /\bhigh (roe|return on equity|return on capital)\b/,
      /\bstrong return on (equity|capital)\b/,
    ],
    filters: [f("roe", ">", 15)],
  },
  {
    id: "pricing_power",
    patterns: [/pouvoir de (fixation des )?prix/, /\bpricing power\b/, /marges? brutes? elevees?/, /\bhigh gross margins?\b/],
    filters: [f("gross_margin", ">", 40)],
  },
  {
    id: "high_margins",
    patterns: [/forte rentabilite/, /\btres rentables?\b/, /\bhighly profitable\b/, /\bmarges? (elevees?|fortes?)\b/, /\bfortes? marges?\b/, /\bhigh (operating )?margins?\b/],
    filters: [f("operating_margin", ">", 15)],
  },
  {
    id: "profitable",
    patterns: [/\brentables?\b/, /\bprofitables?\b/, /\bbeneficiaires?\b/, /\bprofit-making\b/],
    filters: [f("net_margin", ">", 0), f("operating_margin", ">", 0)],
  },
  {
    id: "growth_strong",
    group: "growth",
    patterns: [/\bforte croissance\b/, /\bcroissance (forte|rapide|elevee)\b/, /\bhyper ?croissance\b/, /\b(high|strong|rapid|fast) growth\b/, /\bfast[- ]growing\b/],
    filters: [f("revenue_cagr_2y", ">", 15)],
  },
  {
    id: "growth_steady",
    group: "growth",
    patterns: [/\bcroissance (reguliere|stable|constante|soutenue|durable)\b/, /\bcroissent regulierement\b/, /\b(steady|consistent|stable|sustained|regular) growth\b/, /\bgrowing steadily\b/],
    filters: [f("revenue_cagr_2y", ">", 5)],
  },
  {
    id: "growth_any",
    group: "growth",
    patterns: [/\ben croissance\b/, /\bcroissance\b/, /\bgrowing\b/, /\bgrowth\b/],
    filters: [f("revenue_growth_yoy", ">", 0)],
  },
  {
    id: "debt_free",
    group: "leverage",
    patterns: [/\bsans dette\b/, /\bpas de dette\b/, /\bdebt[- ]free\b/, /\bno debt\b/],
    filters: [f("debt_to_equity", "<", 0.1)],
    note: "Les sociétés ne déclarant aucune dette long terme apparaissent en « données manquantes » (aucune valeur n'est supposée nulle).",
  },
  {
    id: "low_leverage",
    group: "leverage",
    patterns: [/\bfaible(ment)? endette(ment|es?)?\b/, /\bpeu endette(es?)?\b/, /\blow (debt|leverage)\b/, /\blittle debt\b/, /\bbilan solide\b/, /\b(strong|solid|conservative) balance sheet\b/],
    filters: [f("debt_to_equity", "<", 0.5)],
  },
  {
    id: "net_cash",
    patterns: [/\btresorerie nette( positive)?\b/, /\bnet cash( position)?\b/],
    filters: [f("net_cash", ">", 0)],
  },
  {
    id: "fcf_strong",
    group: "cash",
    patterns: [/\bforte (marge de fcf|generation de (cash|tresorerie))\b/, /\bhigh fcf margins?\b/, /\bstrong (free )?cash[- ]?(flow|generation)\b/],
    filters: [f("fcf_margin", ">", 10)],
  },
  {
    id: "fcf_positive",
    group: "cash",
    patterns: [/\bgenerent? (du|de la) (cash|tresorerie)\b/, /\b(free cash[- ]?flow|fcf) positifs?\b/, /\bpositive (free cash[- ]?flow|fcf)\b/, /\bcash[- ]generative\b/, /\bgenerate cash\b/],
    filters: [f("fcf", ">", 0)],
  },
];

const NO_MARKET = "Les frames SEC ne contiennent aucune donnée de marché (cours, nombre d'actions × prix) ; ce critère n'est pas calculé. Fournissez une capitalisation/un cours pour l'activer.";
const UNSUPPORTED: { id: string; patterns: RegExp[]; reason: string }[] = [
  {
    id: "market_cap",
    patterns: [/\b(tres )?(grandes?|petites?|moyennes?|micro) cap(italisation)?s?\b/, /\b(large|mid|small|micro|mega)[- ]?caps?\b/, /\bcapitalisations?( boursieres?)?\b/, /\bmarket cap(italization)?s?\b/],
    reason: `Capitalisation boursière : ${NO_MARKET} Le chiffre d'affaires n'est pas utilisé comme substitut pour ne pas deviner.`,
  },
  {
    id: "valuation",
    patterns: [/\bsous[- ]?evaluee?s?\b/, /\bpas cheres?\b/, /\bbon marche\b/, /\bvalorisations?\b/, /\bundervalued\b/, /\bcheap\b/, /\bvaluations?\b/, /\bper (faible|bas)\b/, /\blow p\/?e\b/, /\bprice[- ]to[- ]\w+\b/, /\brendement (du |de )?(dividende|fcf|free cash[- ]?flow)\b/, /\b(dividend|fcf|earnings) yield\b/],
    reason: `Valorisation / rendement : ${NO_MARKET}`,
  },
  {
    id: "dividends",
    patterns: [/\bdividendes?\b/, /\bdividends?\b/],
    reason: "Dividendes : non chargés dans les frames du screener (et le rendement nécessite un cours).",
  },
  {
    id: "sector",
    patterns: [/\bsecteurs?\b/, /\bsectors?\b/, /\b(tech|technologie|technologiques?|technology|banques?|bancaires?|banks?|sante|healthcare|pharma\w*|biotech\w*|energie|energy|industrielles?|industrials?|logiciels?|software|semi-?conducteurs?|semiconductors?|assurances?|insurance|immobilier|real estate)\b/],
    reason: "Secteur : les frames SEC n'indiquent ni secteur ni code SIC (il faudrait les métadonnées de dépôt « submissions »).",
  },
  {
    id: "price",
    patterns: [/\bmomentum\b/, /\bperformance boursiere\b/, /\bcours de bourse\b/, /\bstock price\b/, /\bvolatilite\b/, /\bvolatility\b/],
    reason: `Données de cours : ${NO_MARKET}`,
  },
];

const EUROPE = ["AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE", "GB", "CH", "NO", "IS", "LI"];
const REGIONS: { region: string; countries: string[]; patterns: RegExp[] }[] = [
  { region: "Europe", countries: EUROPE, patterns: [/\beurope(en|enne|ens|ennes)?\b/, /\beuropean\b/, /\bzone euro\b/, /\beurozone\b/] },
  { region: "France", countries: ["FR"], patterns: [/\bfrancaise?s?\b/, /\bfrance\b/, /\bfrench\b/] },
  { region: "Royaume-Uni", countries: ["GB"], patterns: [/\bbritanniques?\b/, /\broyaume[- ]uni\b/, /\bbritish\b/, /\bu\.?k\.?\b/] },
  { region: "États-Unis", countries: ["US"], patterns: [/\bamericaine?s?\b/, /\betats[- ]unis\b/, /\bamerican\b/, /\busa\b/, /\bu\.s\.?\b/, /\bus (companies|stocks|firms|equities)\b/] },
  { region: "Chine", countries: ["CN", "HK"], patterns: [/\bchinoise?s?\b/, /\bchine\b/, /\bchinese\b/, /\bchina\b/] },
  { region: "Canada", countries: ["CA"], patterns: [/\bcanadienne?s?\b/, /\bcanada\b/, /\bcanadian\b/] },
  { region: "Japon", countries: ["JP"], patterns: [/\bjaponaise?s?\b/, /\bjapon\b/, /\bjapanese\b/, /\bjapan\b/] },
];

// explicit numeric conditions, e.g. "ROE > 20 %", "marge nette supérieure à 10%", "debt to equity below 0.3"
const METRIC_ALIASES: [string, MetricKey][] = [
  ["marge operationnelle", "operating_margin"], ["operating margin", "operating_margin"], ["marge d'exploitation", "operating_margin"],
  ["marge nette", "net_margin"], ["net margin", "net_margin"],
  ["marge brute", "gross_margin"], ["gross margin", "gross_margin"],
  ["marge de fcf", "fcf_margin"], ["fcf margin", "fcf_margin"],
  ["tcam", "revenue_cagr_2y"], ["cagr", "revenue_cagr_2y"],
  ["croissance du ca", "revenue_growth_yoy"], ["croissance du chiffre d'affaires", "revenue_growth_yoy"], ["revenue growth", "revenue_growth_yoy"], ["croissance", "revenue_growth_yoy"],
  ["dette/capitaux propres", "debt_to_equity"], ["dette / capitaux propres", "debt_to_equity"], ["debt to equity", "debt_to_equity"], ["debt-to-equity", "debt_to_equity"], ["d/e", "debt_to_equity"],
  ["roe", "roe"], ["roa", "roa"],
];
const OPS: [string, ScreenerFilter["op"]][] = [
  [">=", ">="], ["<=", "<="], [">", ">"], ["<", "<"],
  ["superieure ou egale a", ">="], ["superieur ou egal a", ">="], ["inferieure ou egale a", "<="], ["inferieur ou egal a", "<="],
  ["superieure a", ">"], ["superieur a", ">"], ["inferieure a", "<"], ["inferieur a", "<"], ["au moins", ">="], ["au plus", "<="], ["plus de", ">"], ["moins de", "<"],
  ["greater than", ">"], ["less than", "<"], ["at least", ">="], ["at most", "<="], ["above", ">"], ["below", "<"], ["over", ">"], ["under", "<"],
];
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const NUMERIC_RE = new RegExp(
  `(${[...METRIC_ALIASES].sort((a, b) => b[0].length - a[0].length).map((a) => esc(a[0])).join("|")})\\s*(?:de |of |est |is )?\\s*(${OPS.map((o) => esc(o[0])).join("|")})\\s*(-?\\d+(?:[.,]\\d+)?)\\s*(%|x|×)?`,
);

const STOPWORDS = new Set(
  "les des une un le la de du et ou avec a au aux en pour qui que dont sur par entreprises entreprise societes societe actions action titres valeurs je veux cherche trouve montre liste moi ayant avec tres plus bien bonne bon bonnes the a an and or of with for in on to that which companies company stocks stock firms show me find list i want looking having good very".split(" "),
);

/** lowercase + accent-free, same length as the NFC input (index-aligned) */
function normalize(s: string) {
  let out = "";
  for (const ch of s) {
    const n = ch.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
    out += n.length === ch.length ? n : ch.length === 1 ? (n[0] ?? " ") : ch;
  }
  return out.replace(/[’‘]/g, "'");
}

export function parseScreenerQuery(query: string, opts: { metadata?: CountryMetadata } = {}): NlResult {
  const original = query.normalize("NFC");
  let text = normalize(original);
  const consume = (idx: number, len: number) => {
    const trig = original.slice(idx, idx + len).trim();
    text = text.slice(0, idx) + " ".repeat(len) + text.slice(idx + len);
    return trig;
  };

  const filters: ScreenerFilter[] = [];
  const explanation: NlExplanation[] = [];
  const unsupported: NlUnsupported[] = [];
  let country: NlCountryFilter | undefined;

  const add = (flt: ScreenerFilter, trigger: string, rule: string, note?: string) => {
    const dirUp = flt.op === ">" || flt.op === ">=";
    const existing = filters.findIndex((x) => x.metric === flt.metric && x.op !== "between" && (x.op === ">" || x.op === ">=") === dirUp);
    if (existing >= 0) {
      const ex = filters[existing];
      const stricter = dirUp ? (flt.value as number) > (ex.value as number) : (flt.value as number) < (ex.value as number);
      const e = explanation[existing];
      if (stricter) {
        filters[existing] = flt;
        e.filter = flt;
        e.description = describeFilter(flt);
        e.rule = `${e.rule}+${rule}`;
      }
      if (!e.triggers.includes(trigger)) e.triggers.push(trigger);
      return;
    }
    filters.push(flt);
    explanation.push({ filter: flt, description: describeFilter(flt), triggers: [trigger], rule, note });
  };

  // 1) explicit numeric conditions
  for (let guard = 0; guard < 20; guard++) {
    const m = NUMERIC_RE.exec(text);
    if (!m) break;
    const metric = METRIC_ALIASES.find((a) => a[0] === m[1])![1];
    const op = OPS.find((o) => o[0] === m[2])![1];
    let value = Number(m[3].replace(",", "."));
    const unit = METRIC_BY_KEY[metric].unit;
    let note: string | undefined;
    if (unit === "pct" && m[4] !== "%" && value !== 0 && Math.abs(value) < 1) {
      note = `« ${m[3]} » sans % interprété comme ${value * 100} %.`;
      value = Math.round(value * 10000) / 100;
    }
    const trig = consume(m.index, m[0].length);
    add({ metric, op, value, unit }, trig, "numeric", note);
  }

  // 2) unsupported concepts (consumed first so e.g. "tech" is not mis-read)
  for (const u of UNSUPPORTED) {
    for (const p of u.patterns) {
      const m = p.exec(text);
      if (!m) continue;
      unsupported.push({ text: consume(m.index, m[0].length), reason: u.reason });
    }
  }

  // 3) geography
  const hasMeta = !!opts.metadata && Object.keys(opts.metadata).length > 0;
  for (const r of REGIONS) {
    for (const p of r.patterns) {
      const m = p.exec(text);
      if (!m) continue;
      const trig = consume(m.index, m[0].length);
      if (!hasMeta) {
        unsupported.push({
          text: trig,
          reason:
            "Géographie : les frames SEC n'indiquent ni pays de cotation ni pays de domiciliation (seule une adresse déclarée « loc »). Fournissez une table de métadonnées pays pour appliquer ce critère.",
        });
      } else if (!country) country = { in: [...r.countries], region: r.region, triggers: [trig], source: "metadata" };
      else {
        country.in = [...new Set([...country.in, ...r.countries])];
        country.region = `${country.region} + ${r.region}`;
        country.triggers.push(trig);
      }
    }
  }

  // 4) keyword rules
  const usedGroups = new Set<string>();
  for (const rule of RULES) {
    for (const p of rule.patterns) {
      const m = p.exec(text);
      if (!m) continue;
      const trig = consume(m.index, m[0].length);
      if (rule.group && usedGroups.has(rule.group)) continue;
      if (rule.group) usedGroups.add(rule.group);
      for (const flt of rule.filters) add(flt, trig, rule.id, rule.note);
    }
  }

  const ignored = text
    .split(/[^a-z0-9%'-]+/)
    .map((w) => w.replace(/^'+|'+$/g, ""))
    .filter((w) => w.length > 2 && !STOPWORDS.has(w) && !/^(l|d|qu)'/.test(w));

  return { query, filters, country, explanation, unsupported, ignored };
}

/** Country metadata derived from frames `loc` (declared business address — NOT listing or incorporation country). */
export function metadataFromFrameLocations(records: { cik: number; loc: string | null }[]): CountryMetadata {
  const out: CountryMetadata = {};
  for (const r of records) {
    const c = r.loc?.split("-")[0]?.toUpperCase();
    if (c && /^[A-Z0-9]{2}$/.test(c)) out[String(r.cik)] = { country: c };
  }
  return out;
}
