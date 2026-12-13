import "server-only";
import { CONCEPTS } from "./concepts";
import { DERIVED, latest, sectorRelevance } from "./metrics";
import { seriesFor, type CompanyRow } from "./service";
import type { Granularity, Point, SeriesMap } from "./normalize";
import { fetchYahoo, ecbRate } from "../providers/market";
import { accountingChecks, detectSplit } from "@/lib/verification";

export type MetricMeta = { key: string; label: string; kind: "currency" | "pct" | "x" | "per_share" | "shares"; group: string; explain: string; formula?: string; better?: "higher" | "lower" };
export type CompactSeries = { periods: string[]; periodEnds: string[]; values: Record<string, (number | null)[]>; flags: Record<string, (string | null)[]> };

const GROUP_LABEL: Record<string, string> = { income: "Compte de résultat", balance: "Bilan", cashflow: "Flux de trésorerie", shares: "Actions" };

export function metricCatalog(): MetricMeta[] {
  return [
    ...CONCEPTS.map((c) => ({ key: c.key, label: c.label, kind: (c.unit === "currency" ? "currency" : c.unit === "per_share" ? "per_share" : "shares") as MetricMeta["kind"], group: GROUP_LABEL[c.statement], explain: c.description })),
    ...DERIVED.map((d) => ({ key: d.key, label: d.label, kind: (d.kind === "days" ? "x" : d.kind) as MetricMeta["kind"], group: { profitability: "Rentabilité", growth: "Croissance", cash: "Flux de trésorerie", balance: "Bilan", returns: "Rentabilité du capital", income: "Compte de résultat" }[d.group], explain: d.explain, formula: d.formula, better: d.better })),
  ];
}

export function compact(s: SeriesMap): CompactSeries {
  const all = new Map<string, string>();
  for (const pts of Object.values(s)) for (const p of pts) if (!all.has(p.period) || all.get(p.period)! < p.periodEnd) all.set(p.period, p.periodEnd);
  const periods = [...all.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const values: CompactSeries["values"] = {};
  const flags: CompactSeries["flags"] = {};
  for (const [k, pts] of Object.entries(s)) {
    const m = new Map(pts.map((p) => [p.period, p]));
    values[k] = periods.map(([per]) => m.get(per)?.value ?? null);
    flags[k] = periods.map(([per]) => {
      const p = m.get(per);
      if (!p?.provenance) return null;
      if (p.provenance.kind === "reported") return p.provenance.revision ? "R" : null;
      return p.provenance.kind === "derived" ? "D" : p.provenance.assumptions?.length ? "A" : "C";
    });
  }
  return { periods: periods.map((p) => p[0]), periodEnds: periods.map((p) => p[1]), values, flags };
}

export async function allGranularities(c: CompanyRow) {
  const out = {} as Record<Granularity, CompactSeries>;
  for (const g of ["annual", "quarterly", "ttm"] as Granularity[]) out[g] = compact(await seriesFor(c, g));
  return out;
}

export type VerificationIssue = { period: string; check: string; severity: "warn" | "fail"; message: string };

/** Accounting identities and corporate-action detection on the normalized annual series. */
export async function verificationReport(c: CompanyRow): Promise<VerificationIssue[]> {
  const a = await seriesFor(c, "annual");
  const at = (k: string, per: string) => a[k]?.find((p) => p.period === per)?.value ?? null;
  const periods = [...new Set((a.total_assets ?? a.revenue ?? []).map((p) => p.period))].slice(-10);
  const out: VerificationIssue[] = [];
  for (const per of periods) {
    for (const i of accountingChecks({
      assets: at("total_assets", per),
      liabilities: at("total_liabilities", per),
      equity: at("equity", per),
      revenue: at("revenue", per),
      costOfRevenue: at("cost_of_revenue", per),
      grossProfit: at("gross_profit", per),
      cash: at("cash", per),
    }))
      out.push({ period: per, ...i });
  }
  const sh = a.shares_diluted ?? [];
  for (let i = 1; i < sh.length; i++) {
    const s = detectSplit(sh[i - 1].value, sh[i].value);
    if (s) out.push({ period: sh[i].period, check: "split", severity: "warn", message: s.message });
  }
  for (const pts of Object.values(a))
    for (const p of pts)
      if (p.provenance?.kind === "reported" && p.provenance.revision && periods.includes(p.period))
        out.push({ period: p.period, check: "restatement", severity: "warn", message: `Retraitement : ${p.provenance.concept} publié ${p.provenance.revision.originalValue.toLocaleString("fr-FR")} puis ${p.value?.toLocaleString("fr-FR")}` });
  return out;
}

export type Valuation = {
  price: number | null;
  priceCurrency: string | null;
  asOf: string | null;
  exchange: string | null;
  fx: { pair: string; rate: number; date: string } | null;
  sharesOutstanding: { value: number; date: string } | null;
  marketCap: number | null;
  ev: number | null;
  multiples: { key: string; label: string; value: number | null; formula: string; basis: string; note?: string; notRelevant?: string }[];
  warnings: string[];
  spark: [number, number][];
  error?: string;
};

/** Market-based multiples: price (delayed) × shares (latest filing), with explicit FX conversion. */
export async function valuation(c: CompanyRow): Promise<Valuation> {
  const ttm = await seriesFor(c, "ttm");
  const annual = await seriesFor(c, "annual");
  const warnings: string[] = [];
  let q: Awaited<ReturnType<typeof fetchYahoo>> = null;
  let error: string | undefined;
  // SEC class shares use a dot (BRK.B → BRK-B on Yahoo); European symbols keep their market suffix (MC.PA)
  const esef = c.source === "esef";
  const symbol = esef ? (/^[A-Z0-9]{18}[0-9]{2}$/.test(c.ticker) ? null : c.ticker) : c.ticker.replace(".", "-");
  try {
    if (symbol) q = await fetchYahoo(symbol, "1y");
    else error = "Aucune cotation identifiée pour cet émetteur.";
  } catch (e) {
    error = (e as Error).message;
  }
  // London quotes are in pence (GBp): convert to pounds before any multiple
  if (q && (q.currency === "GBp" || q.currency === "GBX")) {
    q = { ...q, currency: "GBP", price: q.price != null ? q.price / 100 : null, prev: q.prev != null ? q.prev / 100 : q.prev, spark: q.spark.map(([t, v]) => [t, v / 100] as [number, number]) };
  }
  // Freshness guard: a multiple must never mix today's price with a stale fundamental.
  const ref = latest(ttm.revenue) ?? latest(annual.revenue) ?? latest(annual.net_income);
  const stale: Record<string, string> = {};
  const pick = (k: string): Point | undefined => {
    const p = latest(ttm[k]) ?? latest(annual[k]);
    if (p && ref && Date.parse(ref.periodEnd) - Date.parse(p.periodEnd) > 400 * 86400e3) {
      stale[k] = `Dernière valeur publiée sous un concept reconnu : ${p.period} — trop ancienne pour être rapprochée du cours actuel.`;
      return undefined;
    }
    return p;
  };
  const sh = latest(annual.shares_outstanding) ?? latest(ttm.shares_outstanding);
  let shares = latest((await seriesFor(c, "quarterly")).shares_outstanding) ?? sh;
  if (!shares && esef) {
    // many European reports tag only the weighted average share count: usable, but stated as an approximation
    const wa = latest(annual.shares_diluted);
    if (wa?.value != null) {
      shares = wa;
      warnings.push(`Nombre d'actions en circulation non publié sous un concept standard : la capitalisation utilise le nombre moyen pondéré dilué d'actions de ${wa.period} (approximation).`);
    }
  }
  const rc = c.reporting_currency ?? "USD";
  const pc = q?.currency ?? null;
  let fx: Valuation["fx"] = null;
  let conv = 1; // reporting-currency → price-currency
  if (q && pc && pc !== rc) {
    const a = await ecbRate(pc);
    const b = await ecbRate(rc);
    if (a && b) {
      conv = a.rate / b.rate;
      fx = { pair: `${rc}→${pc}`, rate: conv, date: a.date };
      warnings.push(`Cotation en ${pc}, comptes en ${rc} : conversion au taux de référence BCE du ${a.date} (1 ${rc} = ${conv.toFixed(4)} ${pc}).${esef ? "" : " Titre probablement coté sous forme d'ADR : le calcul suppose 1 ADR = 1 action ordinaire, ce que mona. ne peut pas vérifier automatiquement."}`);
    } else {
      warnings.push(`Cotation en ${pc}, comptes en ${rc} : aucun taux BCE disponible — multiples non calculés.`);
    }
  }
  const price = q?.price ?? null;
  const canValue = price != null && shares?.value != null && (pc === rc || fx);
  const mcap = canValue ? price! * shares!.value! : null;
  const debt = pick("total_debt")?.value ?? null;
  const cash = pick("cash")?.value ?? null;
  const sti = pick("st_investments")?.value ?? 0;
  const ev = mcap != null && debt != null && cash != null ? mcap + (debt - cash - sti) * conv : null;
  const rel = sectorRelevance(c.sic);
  const v = (k: string) => pick(k)?.value ?? null;
  const per = (k: string) => pick(k)?.period ?? "?";
  const m: Valuation["multiples"] = [];
  const add = (key: string, label: string, val: number | null, formula: string, basis: string, note?: string) => m.push({ key, label, value: val != null && Number.isFinite(val) ? val : null, formula, basis, note, notRelevant: rel.notRelevant[key] });
  const eps = v("eps_diluted");
  add("pe", "P/E (TTM)", price != null && eps && eps > 0 ? price / (eps * conv) : null, "Cours / BPA dilué TTM", `BPA ${per("eps_diluted")}`, eps != null && eps <= 0 ? "BPA négatif : non significatif" : undefined);
  m.push({ key: "forward_pe", label: "P/E prospectif", value: null, formula: "Cours / BPA estimé", basis: "—", note: "Non disponible : aucune source d'estimations d'analystes fiable n'est connectée (FMP sous licence requis)." });
  const ebitda = v("ebitda");
  add("ev_ebitda", "EV / EBITDA", ev != null && ebitda && ebitda > 0 ? ev / (ebitda * conv) : null, "VE / EBITDA TTM", `EBITDA ${per("ebitda")}`);
  if (rel.notRelevant.ebitda) m[m.length - 1].notRelevant = rel.notRelevant.ebitda;
  const rev = v("revenue");
  add("ev_revenue", "EV / CA", ev != null && rev ? ev / (rev * conv) : null, "VE / CA TTM", `CA ${per("revenue")}`);
  const eq = v("equity");
  add("pb", "P/B", mcap != null && eq && eq > 0 ? mcap / (eq * conv) : null, "Capitalisation / capitaux propres", `CP ${per("equity")}`);
  const fcf = v("fcf");
  add("fcf_yield", "Rendement FCF", mcap && fcf != null ? (fcf * conv) / mcap : null, "FCF TTM / capitalisation", `FCF ${per("fcf")}`, stale.fcf);
  if (rel.notRelevant.fcf) m[m.length - 1].notRelevant = rel.notRelevant.fcf;
  const div = v("dividends_paid");
  add("div_yield", "Rendement du dividende", mcap && div != null ? (Math.abs(div) * conv) / mcap : null, "Dividendes versés TTM / capitalisation", `Dividendes ${per("dividends_paid")}`, stale.dividends_paid);
  add("nd_ebitda", "Dette nette / EBITDA", v("net_debt_to_ebitda"), "Dette nette / EBITDA", per("net_debt_to_ebitda"));
  if (rel.notRelevant.net_debt_to_ebitda) m[m.length - 1].notRelevant = rel.notRelevant.net_debt_to_ebitda;
  if (!q && !error) warnings.push("Fournisseur de cours désactivé : multiples de marché non calculés.");
  if (error) warnings.push(`Cours indisponible (${error}) : multiples de marché non calculés.`);
  return {
    price,
    priceCurrency: pc,
    asOf: q?.asOf ?? null,
    exchange: q?.exchange ?? null,
    fx,
    sharesOutstanding: shares?.value != null ? { value: shares.value, date: shares.periodEnd } : null,
    marketCap: mcap,
    ev,
    multiples: m,
    warnings,
    spark: q?.spark ?? [],
    error,
  };
}
