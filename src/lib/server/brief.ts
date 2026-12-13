import "server-only";
import { asUser, q } from "./db";
import { getMacro, getQuotes, type MacroLatest, type Quote } from "./providers/market";
import { describeFiling } from "./alerts";
import { F } from "./fundamentals/metrics";

/**
 * Daily Brief — composed deterministically from stored, sourced data (market data, official series,
 * SEC filings, news headlines as published by their sources). It never writes an interpretation:
 * "why it matters" is only produced on request by the assistant and labelled as interpretation.
 */
export type BriefSource = { label: string; url?: string; at?: string | null; kind: "official" | "media" | "market" | "filing" | "calc" };
export type BriefItem = {
  what: string; // what happened (fact)
  detail?: string; // supporting facts
  companies?: { ticker: string; name?: string }[];
  categories?: string[];
  eventAt?: string | null; // date of the event / observation
  publishedAt?: string | null; // date of publication by the source
  tone?: "up" | "down" | "neutral" | "warn";
  sources: BriefSource[];
  isNew?: boolean;
  href?: string;
  storyId?: string;
};
export type BriefSection = { id: string; question: string; items: BriefItem[]; empty: string };
export type Brief = { generatedAt: string; sections: BriefSection[]; coverage: string[] };

const pct = (x: number) => `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toLocaleString("fr-FR", { maximumFractionDigits: 2, minimumFractionDigits: 2 })} %`;
const num = (x: number, d = 2) => x.toLocaleString("fr-FR", { maximumFractionDigits: d, minimumFractionDigits: d });

function zScore(qt: Quote): number | null {
  const pts = qt.spark ?? [];
  if (!pts.length || qt.change_pct == null) return null;
  const rets: number[] = [];
  for (let i = 1; i < pts.length - 1; i++) rets.push(pts[i][1] / pts[i - 1][1] - 1);
  const sd = F.stdev(rets);
  return sd ? qt.change_pct / sd : null;
}

const qSource = (qt: Quote): BriefSource => ({ label: `${qt.name} — Yahoo Finance, différé`, url: qt.source_url ?? undefined, at: qt.as_of, kind: "market" });
const mSource = (m: MacroLatest): BriefSource => ({
  label: `${m.title} — ${m.provider === "fred" ? "FRED" : m.provider === "ecb" ? "BCE" : m.provider}`,
  url: m.sourceUrl,
  at: m.date,
  kind: "official",
});

export type StoryRow = {
  id: string;
  headline: string;
  first_seen_at: string | null;
  latest_at: string | null;
  categories: string[];
  companies: { ticker: string; name?: string }[];
  source_count: number;
  score: number | null;
  articles: { title: string; url: string; source: string; kind: string; published_at: string | null; summary: string | null }[];
};

/**
 * Same publisher, same minute window, one French and one English edition (e.g. Investing.com / Investing.com France):
 * keep one story (French edition preferred) and list the other as an additional source.
 */
export function mergeTranslations(stories: StoryRow[]): StoryRow[] {
  const root = (src: string) => src.split(" — ")[0].replace(/\s+(France|FR|Deutschland|España)$/i, "").trim().toLowerCase();
  const numbers = (t: string) => (t.match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => n.replace(",", ".")).sort().join("|");
  const out: StoryRow[] = [];
  for (const s of stories) {
    const a = s.articles[0];
    const twin = a
      ? out.find((o) => {
          const b = o.articles[0];
          if (!b || root(b.source) !== root(a.source) || b.source === a.source) return false;
          if (!a.published_at || !b.published_at || Math.abs(Date.parse(a.published_at) - Date.parse(b.published_at)) > 5 * 60e3) return false;
          const sameCos = s.companies.length > 0 && s.companies.map((c) => c.ticker).sort().join() === o.companies.map((c) => c.ticker).sort().join();
          return sameCos || (numbers(s.headline) !== "" && numbers(s.headline) === numbers(o.headline));
        })
      : undefined;
    if (!twin) {
      out.push(s);
      continue;
    }
    const fr = /France|FR/.test(a.source) ? s : twin;
    const other = fr === s ? twin : s;
    const merged = { ...fr, articles: [...fr.articles, ...other.articles], source_count: fr.source_count };
    out[out.indexOf(twin)] = merged;
  }
  return out;
}

export async function loadStories(opts: { category?: string; limit?: number; sinceHours?: number } = {}): Promise<StoryRow[]> {
  const params: unknown[] = [opts.sinceHours ?? 72, opts.limit ?? 40];
  let filter = "";
  if (opts.category) {
    params.push(JSON.stringify([opts.category]));
    filter = ` and s.categories @> $${params.length}::jsonb`;
  }
  return q<StoryRow>(
    `select s.id, s.headline, s.first_seen_at, s.latest_at, s.categories, s.companies, s.source_count, s.score,
       coalesce((select jsonb_agg(jsonb_build_object('title', a.title, 'url', a.url, 'source', a.source, 'kind', a.kind, 'published_at', a.published_at, 'summary', a.summary)
                 order by (a.kind = 'official') desc, a.published_at) from news_articles a where a.story_id = s.id), '[]'::jsonb) articles
     from news_stories s
     where coalesce(s.latest_at, s.first_seen_at) > now() - ($1 || ' hours')::interval${filter}
     order by s.score desc nulls last, s.latest_at desc
     limit $2`,
    params,
  ).then(mergeTranslations);
}

const storyItem = (s: StoryRow, since: string | null): BriefItem => ({
  what: s.headline,
  detail: s.articles.find((a) => a.summary)?.summary ?? undefined,
  companies: s.companies,
  categories: s.categories,
  eventAt: null,
  publishedAt: s.articles[0]?.published_at ?? s.first_seen_at,
  sources: s.articles.slice(0, 4).map((a) => ({ label: a.source, url: a.url, at: a.published_at, kind: a.kind === "official" ? "official" : "media" })),
  isNew: !!since && !!s.first_seen_at && s.first_seen_at > since,
  storyId: s.id,
});

export async function buildBrief(opts: { userId?: string | null; since?: string | null } = {}): Promise<Brief> {
  const since = opts.since ?? null;
  const [quotes, macro, stories] = await Promise.all([getQuotes(), getMacro(), loadStories({ sinceHours: 48, limit: 80 })]);
  const sections: BriefSection[] = [];
  const isNewAt = (at?: string | null) => !!since && !!at && at > since;

  // 1. Markets
  const idx = quotes.filter((x) => x.category === "index" && x.change_pct != null).sort((a, b) => Math.abs(b.change_pct!) - Math.abs(a.change_pct!));
  const items1: BriefItem[] = idx.slice(0, 5).map((x) => ({
    what: `${x.name} ${pct(x.change_pct!)} à ${num(x.value!)}`,
    detail: `Par rapport à la clôture précédente (${num(x.prev_close!)}).`,
    eventAt: x.as_of,
    tone: x.change_pct! > 0 ? "up" : x.change_pct! < 0 ? "down" : "neutral",
    sources: [qSource(x)],
  }));
  for (const id of ["US10Y", "EA10Y"]) {
    const m = macro.find((x) => x.id === id);
    if (m?.value != null && m.prev != null) {
      const bp = Math.round((m.value - m.prev) * 100);
      items1.push({ what: `${m.title} : ${num(m.value)} % (${bp >= 0 ? "+" : "−"}${Math.abs(bp)} pb)`, detail: `Observation du ${m.date}, précédente le ${m.prevDate}.`, eventAt: m.date, tone: "neutral", sources: [mSource(m)] });
    }
  }
  sections.push({ id: "markets", question: "Mouvements significatifs des marchés", items: items1, empty: "Données de marché non disponibles : synchronisation en échec ou pas encore effectuée." });

  // 2. Central banks: policy rates (official series) + central-bank news from official feeds
  const items2: BriefItem[] = [];
  for (const id of ["ECBDFR", "EFFR"]) {
    const m = macro.find((x) => x.id === id);
    if (m?.value != null) items2.push({ what: `${m.title} : ${num(m.value)} %`, detail: m.prev != null && m.prev !== m.value ? `Précédente observation : ${num(m.prev)} % (${m.prevDate}).` : "Inchangé depuis la précédente observation.", eventAt: m.date, sources: [mSource(m)] });
  }
  items2.push(...stories.filter((s) => s.categories.includes("central_banks")).slice(0, 5).map((s) => storyItem(s, since)));
  sections.push({ id: "central_banks", question: "Annonces des banques centrales", items: items2, empty: "Aucune annonce de banque centrale dans les flux suivis depuis 48 h." });

  // 3. Earnings: news + SEC filings (8-K item 2.02, 10-Q, 10-K, 20-F) of tracked companies
  const filings = await q<{ accession: string; form: string; filing_date: string; items: string | null; url: string; ticker: string; name: string }>(
    `select f.accession, f.form, f.filing_date, f.items, f.url, c.ticker, c.name from filings f join companies c on c.id = f.company_id
     where f.filing_date >= current_date - 3 and (f.form in ('10-K','10-Q','20-F','40-F') or (f.form = '8-K' and f.items like '%2.02%'))
     order by f.filing_date desc limit 12`,
  );
  const items3: BriefItem[] = [
    ...filings.map((f) => ({
      what: `${f.ticker} — ${describeFiling(f.form, f.items)}`,
      detail: f.name,
      companies: [{ ticker: f.ticker, name: f.name }],
      eventAt: f.filing_date,
      publishedAt: f.filing_date,
      sources: [{ label: `SEC EDGAR ${f.form} ${f.accession}`, url: f.url, at: f.filing_date, kind: "filing" as const }],
      isNew: isNewAt(f.filing_date),
      href: `/companies/${f.ticker}`,
    })),
    ...stories.filter((s) => s.categories.includes("earnings")).slice(0, 6).map((s) => storyItem(s, since)),
  ];
  sections.push({ id: "earnings", question: "Publications de résultats", items: items3, empty: "Aucune publication de résultats détectée dans les sources suivies depuis 3 jours." });

  // 4. Companies in the news
  const withCos = stories.filter((s) => s.companies.length && !s.categories.includes("earnings")).slice(0, 6);
  sections.push({ id: "companies", question: "Entreprises qui font l'actualité", items: withCos.map((s) => storyItem(s, since)), empty: "Aucune entreprise cotée identifiée avec certitude dans les titres récents." });

  // 5. Sector moves (|z| ≥ 2 vs 3-month daily volatility)
  const sect = quotes
    .filter((x) => x.category === "sector")
    .map((x) => ({ x, z: zScore(x) }))
    .filter((e) => e.z != null)
    .sort((a, b) => Math.abs(b.z!) - Math.abs(a.z!));
  const unusual = sect.filter((e) => Math.abs(e.z!) >= 2);
  sections.push({
    id: "sectors",
    question: "Tendances sectorielles",
    items: (unusual.length ? unusual : sect.slice(0, 3)).map(({ x, z }) => ({
      what: `${x.name} ${pct(x.change_pct!)}${Math.abs(z!) >= 2 ? ` — mouvement inhabituel (${Math.abs(z!).toFixed(1)} écarts-types)` : ""}`,
      detail: `Variation du jour rapportée à la volatilité quotidienne sur ~3 mois (${Math.abs(z!).toFixed(1)} σ). Proxy : ETF sectoriels US.`,
      eventAt: x.as_of,
      tone: Math.abs(z!) >= 2 ? "warn" : "neutral",
      sources: [qSource(x), { label: "Calcul mona. (écart-type des rendements quotidiens)", kind: "calc" as const }],
    })),
    empty: "Données sectorielles indisponibles.",
  });

  // 6. Geopolitics with a documented economic angle (as reported by sources)
  const geo = stories.filter((s) => s.categories.includes("geopolitics") && (s.categories.includes("economy") || s.categories.includes("energy") || s.categories.includes("markets"))).slice(0, 4);
  sections.push({ id: "geopolitics", question: "Événements géopolitiques à dimension économique", items: geo.map((s) => storyItem(s, since)), empty: "Aucun titre récent associant géopolitique et économie dans les sources suivies." });

  // 7. Economic data to watch — official latest releases (the forward calendar needs a licensed provider)
  const items7: BriefItem[] = macro
    .filter((m) => m.category === "inflation" || m.category === "labour")
    .filter((m) => m.value != null)
    .map((m) => ({
      what: `${m.title} : ${num(m.value!)} %`,
      detail: `Dernière observation publiée : ${m.date}.${m.verification === "stale" ? " Série non mise à jour récemment par la source." : ""}`,
      eventAt: m.date,
      tone: m.verification === "stale" ? ("warn" as const) : ("neutral" as const),
      sources: [mSource(m)],
      isNew: isNewAt(m.retrievedAt) && !!m.date && !!since && m.date > since.slice(0, 10),
    }));
  sections.push({ id: "economy", question: "Données économiques récentes", items: items7, empty: "Données macroéconomiques non synchronisées." });

  // Personal: watchlist alerts (logged-in only, RLS)
  if (opts.userId) {
    const uid = opts.userId;
    const alerts = await asUser(uid, (t) =>
      t.query<{ title: string; body: string | null; source_url: string | null; created_at: string; ticker: string | null; kind: string }>(
        "select a.title, a.body, a.source_url, a.created_at, c.ticker, a.kind from alert_events a left join companies c on c.id = a.company_id where a.user_id = $1 order by a.created_at desc limit 10",
        [uid],
      ),
    );
    sections.push({
      id: "watchlist",
      question: "Vos sociétés suivies",
      items: alerts.map((a) => ({
        what: a.title,
        detail: a.body ?? undefined,
        eventAt: a.created_at,
        sources: a.source_url ? [{ label: a.kind === "filing" ? "SEC EDGAR" : "Calcul mona.", url: a.source_url, kind: a.kind === "filing" ? ("filing" as const) : ("calc" as const) }] : [],
        isNew: isNewAt(a.created_at),
        href: a.ticker ? `/companies/${a.ticker}` : undefined,
      })),
      empty: "Rien de nouveau sur vos sociétés suivies.",
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    sections,
    coverage: [
      "Cours : Yahoo Finance (différé, non officiel)",
      "Taux et inflation : BCE, FRED, BLS, Fed de New York",
      "Publications : SEC EDGAR",
      "Actualités : flux RSS d'institutions et de médias (titres et extraits fournis par les sources)",
      "Calendrier économique prospectif : non connecté (aucune source gratuite autorisée retenue)",
    ],
  };
}

/** Scheduled job: warms the brief and records its size (the brief itself is computed on read from stored data). */
export async function generateBriefSnapshot(): Promise<number> {
  const b = await buildBrief();
  return b.sections.reduce((s, x) => s + x.items.length, 0);
}
