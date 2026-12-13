"use client";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import type { PortfolioReport } from "@/lib/server/portfolio";
import { SeriesChart, Legend } from "../charts";
import { Empty } from "../ui";
import { fmt, price, dateFr } from "@/lib/format";

const TYPE_LABEL: Record<string, string> = { buy: "Achat", sell: "Vente", dividend: "Dividende", split: "Division", deposit: "Dépôt", withdrawal: "Retrait", fee: "Frais" };
const pct = (v: number | null | undefined) => (v == null ? null : `${(v * 100).toLocaleString("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`);

function Metric({ label, value, reason, hint }: { label: string; value: string | null; reason?: string | null; hint?: string }) {
  return (
    <div className="py-3 pr-4">
      <div className="text-[12px] text-ink-3" title={hint}>{label}</div>
      {value != null ? <div className="num text-[22px] leading-tight mt-0.5">{value}</div> : <div className="text-[13px] text-ink-2 mt-1" title={reason ?? undefined}>Estimation non disponible</div>}
      {value == null && reason && <div className="text-[11px] text-ink-3 mt-0.5 line-clamp-2">{reason}</div>}
    </div>
  );
}

export function PortfolioView({ report: r }: { report: PortfolioReport }) {
  const router = useRouter();
  const [form, setForm] = useState({ ticker: "", type: "buy", date: new Date().toISOString().slice(0, 10), quantity: "", price: "", currency: "USD", fees: "0" });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const v = r.valuation;

  const chart = useMemo(() => {
    if (!r.series || r.series.wealthReason || r.series.wealth.length < 2) return null;
    const w = r.series.wealth;
    const b = r.series.bench;
    const b0 = b.find((x) => x.date >= w[0].date)?.value;
    const bMap = new Map(b.map((x) => [x.date, x.value]));
    return {
      labels: w.map((x) => x.date),
      series: [
        { key: "p", name: "Portefeuille (rendement pondéré par le temps)", type: "line" as const, values: w.map((x) => (x.value - 1) * 100) },
        { key: "b", name: `${r.benchmark === "^GSPC" ? "S&P 500" : r.benchmark} (dividendes réinvestis si disponibles)`, type: "line" as const, values: w.map((x) => (b0 && bMap.has(x.date) ? ((bMap.get(x.date)! / b0) - 1) * 100 : null)) },
      ],
    };
  }, [r]);

  const add = async () => {
    const num = (x: string) => Number(x.replace(",", ".").trim());
    const cash = form.type === "deposit" || form.type === "withdrawal";
    const problem =
      !cash && !/^[A-Za-z0-9.^=-]{1,12}$/.test(form.ticker.trim()) ? "Symbole invalide (ex. AAPL, MC.PA)."
      : !/^\d{4}-\d{2}-\d{2}$/.test(form.date) || form.date > new Date().toISOString().slice(0, 10) ? "Date invalide : elle ne peut pas être dans le futur."
      : !(num(form.quantity) > 0) ? (form.type === "split" ? "Ratio de division invalide." : cash ? "Montant invalide." : "Quantité invalide : nombre supérieur à 0.")
      : form.type !== "split" && !cash && !(num(form.price || "0") >= 0 && form.price.trim() !== "") ? "Prix invalide."
      : !(num(form.fees || "0") >= 0) ? "Frais invalides."
      : !/^[A-Za-z]{3}$/.test(form.currency.trim()) ? "Devise invalide (code à 3 lettres, ex. EUR)."
      : null;
    if (problem) return setErr(problem);
    setBusy(true);
    setErr(null);
    const res = await fetch("/api/portfolio", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...form, quantity: Number(form.quantity.replace(",", ".")), price: form.type === "split" ? 0 : Number(form.price.replace(",", ".") || "0"), fees: Number(form.fees.replace(",", ".") || "0") }),
    });
    const j = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return setErr(j.error ?? "Erreur");
    setForm((f) => ({ ...f, quantity: "", price: "", fees: "0" }));
    router.refresh();
  };
  const del = async (id: string) => {
    await fetch(`/api/portfolio?id=${id}`, { method: "DELETE" });
    router.refresh();
  };

  const input = "h-9 px-2.5 rounded-md border border-line bg-bg text-[13px] focus:outline-none focus:border-ink";

  return (
    <div className="space-y-12">
      {!r.txs.length ? (
        <Empty title="Aucune transaction">
          Saisissez vos achats, ventes, dividendes et divisions ci-dessous. Les positions, la performance et le risque sont calculés à partir de ce journal et des cours historiques ; rien n&apos;est estimé quand une donnée manque.
        </Empty>
      ) : (
        <>
          <section>
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 rule-t rule-b">
              <Metric label={`Valeur (${r.baseCurrency})`} value={v ? fmt(v.totalValued, "currency", r.baseCurrency) : null} reason="Aucune ligne valorisée" />
              <Metric label="Rendement pondéré par le temps" value={pct(r.metrics?.twr.value)} reason={r.metrics?.twr.reason} hint="Neutralise l'effet des apports et retraits" />
              <Metric label="Rendement annualisé (XIRR)" value={pct(r.metrics?.mwr.rate)} reason={r.metrics?.mwr.reason} hint="Taux de rendement interne des flux, Actual/365" />
              <Metric label="Volatilité annualisée" value={pct(r.metrics?.vol?.value)} reason={r.metrics?.vol?.reason ?? r.metrics?.wealthReason} />
              <Metric label="Perte maximale" value={pct(r.metrics?.dd?.value)} reason={r.metrics?.dd?.reason ?? r.metrics?.wealthReason} />
              <Metric label="Bêta vs S&P 500" value={r.metrics?.beta?.beta.value != null ? r.metrics.beta.beta.value.toFixed(2) : null} reason={r.metrics?.beta?.beta.reason ?? r.metrics?.wealthReason} />
            </div>
            {v && (
              <p className="text-[12px] text-ink-3 mt-2">
                {v.coverage.valued}/{v.coverage.total} lignes valorisées au {dateFr(v.asOf)}. Cours : {v.basedOn.priceSources.join(", ") || "—"}. Change : {v.basedOn.fxSources.join(", ") || "aucune conversion"}. Un cours de plus de {v.basedOn.maxStaleBusinessDays} jours ouvrés est considéré comme indisponible.
              </p>
            )}
          </section>

          {chart ? (
            <section>
              <div className="flex flex-wrap items-baseline justify-between gap-3 mb-3">
                <h2 className="display text-[24px]">Performance cumulée</h2>
                <Legend series={chart.series} />
              </div>
              <SeriesChart labels={chart.labels} series={chart.series} kind="number" height={280} />
              <p className="text-[11.5px] text-ink-3 mt-1">En %, depuis la première transaction. Calcul déterministe à partir de votre journal et des clôtures quotidiennes.</p>
            </section>
          ) : (
            r.series?.wealthReason && <p className="text-[13px] text-ink-2">Historique incomplet : {r.series.wealthReason}</p>
          )}

          {v && (
            <section>
              <h2 className="display text-[24px] mb-3">Positions</h2>
              <div className="overflow-x-auto scroll-thin rule-t">
                <table className="w-full text-[13px] num">
                  <thead>
                    <tr className="text-ink-3 text-left rule-b">
                      <th className="py-2 pr-3 font-normal">Titre</th>
                      <th className="py-2 px-3 font-normal text-right">Quantité</th>
                      <th className="py-2 px-3 font-normal text-right">Prix de revient</th>
                      <th className="py-2 px-3 font-normal text-right">Dernier cours</th>
                      <th className="py-2 px-3 font-normal text-right">Valeur ({r.baseCurrency})</th>
                      <th className="py-2 px-3 font-normal text-right">Poids</th>
                      <th className="py-2 pl-3 font-normal text-right">+/− latente</th>
                    </tr>
                  </thead>
                  <tbody>
                    {v.lines.map((l) => {
                      const p = l.position;
                      const unreal = p && l.price && p.averageCost != null ? (l.price.price - p.averageCost) * p.quantity : null;
                      return (
                        <tr key={l.ticker} className="rule-b">
                          <td className="py-2 pr-3 font-sans">
                            <a href={`/companies/${l.ticker}`} className="font-mono hover:underline">{l.ticker}</a>
                          </td>
                          <td className="py-2 px-3 text-right">{l.quantity.toLocaleString("fr-FR", { maximumFractionDigits: 4 })}</td>
                          <td className="py-2 px-3 text-right">{p?.averageCost != null ? `${price(p.averageCost)} ${p.currency}` : "—"}</td>
                          <td className="py-2 px-3 text-right">{l.price ? <span title={`${l.price.source}, clôture du ${l.price.date}`}>{price(l.price.price)} {l.price.currency} <span className="text-ink-3 text-[11px]">{l.price.date}</span></span> : <span className="text-down text-[12px] font-sans">Donnée indisponible</span>}</td>
                          <td className="py-2 px-3 text-right">{l.value != null ? fmt(l.value, "currency", r.baseCurrency) : <span className="text-ink-3 text-[12px] font-sans" title={l.reason ?? ""}>non valorisée</span>}</td>
                          <td className="py-2 px-3 text-right">{l.weight != null ? pct(l.weight) : "—"}</td>
                          <td className={`py-2 pl-3 text-right ${unreal == null ? "" : unreal >= 0 ? "text-up" : "text-down"}`}>{unreal != null ? `${unreal >= 0 ? "+" : ""}${price(unreal)} ${l.price?.currency}` : "—"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="grid md:grid-cols-3 gap-8 mt-8">
                {r.allocation &&
                  (["sector", "country", "currency"] as const).map((d) => (
                    <div key={d}>
                      <div className="eyebrow mb-2">{d === "sector" ? "Secteur (SIC)" : d === "country" ? "Pays" : "Devise d'exposition"}</div>
                      {r.allocation![d].buckets.map((b) => (
                        <div key={b.key} className="flex items-center gap-2 text-[12.5px] py-0.5">
                          <span className="flex-1 truncate">{b.key}</span>
                          <span className="w-20 h-1.5 bg-surface-2 rounded-sm overflow-hidden"><span className="block h-full bg-ink" style={{ width: `${b.weight * 100}%` }} /></span>
                          <span className="num w-14 text-right">{pct(b.weight)}</span>
                        </div>
                      ))}
                    </div>
                  ))}
              </div>
              {r.concentration?.hhi != null && (
                <p className="text-[12px] text-ink-3 mt-4">
                  Concentration (Herfindahl) : {r.concentration.hhiPoints?.toLocaleString("fr-FR", { maximumFractionDigits: 0 })} points, soit l&apos;équivalent de {r.concentration.effectiveNumber?.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} lignes de poids égal. Cinq premières lignes : {pct(r.concentration.top5Weight)}.
                </p>
              )}
            </section>
          )}

          {(r.issues.length > 0 || r.dataErrors.length > 0) && (
            <section>
              <h2 className="text-[13px] font-medium mb-2">Contrôles et limites</h2>
              <ul className="text-[12.5px] space-y-1">
                {r.dataErrors.map((e) => (
                  <li key={e} className="text-down">Source indisponible — {e}</li>
                ))}
                {r.issues.map((i, k) => (
                  <li key={k} className={i.severity === "error" ? "text-down" : i.severity === "warning" ? "text-warn" : "text-ink-2"}>{i.message}</li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}

      <section>
        <h2 className="display text-[24px] mb-3">Journal des transactions</h2>
        <div className="flex flex-wrap items-end gap-2 mb-2">
          <select className={input} value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })} aria-label="Type">
            {Object.entries(TYPE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          {!["deposit", "withdrawal", "fee"].includes(form.type) && <input className={`${input} w-24 font-mono uppercase`} placeholder="Symbole" value={form.ticker} onChange={(e) => setForm({ ...form, ticker: e.target.value })} aria-label="Symbole" />}
          <input type="date" className={input} value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} aria-label="Date" />
          <input className={`${input} w-28`} inputMode="decimal" placeholder={form.type === "split" ? "Ratio (ex. 2)" : form.type === "deposit" || form.type === "withdrawal" ? "Montant" : "Quantité"} value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} aria-label="Quantité" />
          {!["split", "fee"].includes(form.type) && <input className={`${input} w-28`} inputMode="decimal" placeholder={form.type === "dividend" ? "Dividende / action" : form.type === "deposit" || form.type === "withdrawal" ? "1" : "Prix unitaire"} value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} aria-label="Prix" />}
          <input className={`${input} w-20 uppercase`} value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })} aria-label="Devise" />
          <input className={`${input} w-24`} inputMode="decimal" placeholder="Frais" value={form.fees} onChange={(e) => setForm({ ...form, fees: e.target.value })} aria-label="Frais" />
          <button onClick={add} disabled={busy || !form.quantity} className="h-9 px-3 rounded-md bg-ink text-bg text-[13px] disabled:opacity-50">{busy ? "Ajout…" : "Ajouter"}</button>
        </div>
        {err && <p role="alert" className="text-[12.5px] text-down mb-2">{err}</p>}
        <p className="text-[11.5px] text-ink-3 mb-4">Dividende : quantité = actions détenues, prix = montant par action, frais = retenue à la source. Dépôt/retrait : quantité = montant, prix = 1. Symboles au format Yahoo (ex. MC.PA, ASML.AS).</p>
        {r.txs.length > 0 && (
          <div className="overflow-x-auto scroll-thin rule-t">
            <table className="w-full text-[12.5px] num">
              <tbody>
                {[...r.txs].reverse().map((t) => (
                  <tr key={t.id} className="rule-b">
                    <td className="py-1.5 pr-3 text-ink-3">{t.date}</td>
                    <td className="py-1.5 px-3 font-sans">{TYPE_LABEL[t.type]}</td>
                    <td className="py-1.5 px-3 font-mono">{t.ticker || "—"}</td>
                    <td className="py-1.5 px-3 text-right">{t.quantity.toLocaleString("fr-FR", { maximumFractionDigits: 6 })}</td>
                    <td className="py-1.5 px-3 text-right">{t.type === "split" || t.type === "fee" ? "" : `${price(t.price)} ${t.currency}`}</td>
                    <td className="py-1.5 px-3 text-right text-ink-3">{t.fees ? `frais ${price(t.fees)}` : ""}</td>
                    <td className="py-1.5 pl-3 text-right">
                      <button onClick={() => del(t.id)} className="text-ink-3 hover:text-down p-1" aria-label="Supprimer la transaction"><Trash2 size={13} /></button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
