import Link from "next/link";
import { runScreener, type ScreenerParams, type ScreenerRow } from "@/lib/server/screener/query";
import { METRIC_BY_KEY, type MetricKey } from "@/lib/server/screener/compute";
import { COMPONENT_KEYS } from "@/lib/server/screener/score";
import { PageHeader, Empty } from "@/components/ui";
import { dateFr } from "@/lib/format";

export const dynamic = "force-dynamic";
export const metadata = { title: "Filtre d'actions", description: "Filtrez les sociétés cotées par croissance, marges, rentabilité et endettement, à partir des données XBRL de la SEC.", alternates: { canonical: "/screener" } };

const COLS: MetricKey[] = ["revenue", "revenue_growth_yoy", "operating_margin", "net_margin", "roe", "fcf_margin", "debt_to_equity"];
const COMPONENT_LABEL: Record<string, string> = { quality: "Qualité", growth: "Croissance", profitability: "Rentabilité", balanceSheet: "Bilan", valuation: "Valorisation" };
const EXAMPLES = ["croissance du CA > 15 % et marge opérationnelle > 20 %", "sociétés rentables peu endettées", "marge de FCF supérieure à 10 % en Europe"];

function fmtMetric(k: MetricKey, v: number | null) {
  if (v == null) return null;
  const u = METRIC_BY_KEY[k].unit;
  if (u === "pct") return `${(v * 100).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} %`;
  if (u === "ratio") return v.toLocaleString("fr-FR", { maximumFractionDigits: 2 });
  if (u === "usd_per_share") return `${v.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} $`;
  const a = Math.abs(v);
  return a >= 1e9 ? `${(v / 1e9).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} Md$` : a >= 1e6 ? `${(v / 1e6).toLocaleString("fr-FR", { maximumFractionDigits: 0 })} M$` : `${v.toLocaleString("fr-FR")} $`;
}

export default async function Screener({ searchParams }: { searchParams: Promise<ScreenerParams> }) {
  const sp = await searchParams;
  const r = await runScreener(sp);
  const href = (patch: Partial<ScreenerParams>) => {
    const u = new URLSearchParams();
    const merged = { ...sp, ...patch };
    for (const [k, v] of Object.entries(merged)) if (v) u.set(k, String(v));
    return `/screener?${u.toString()}`;
  };
  const withoutFilter = (i: number) => href({ f: JSON.stringify(r.filters.filter((_, j) => j !== i)), page: undefined });
  const sortLink = (k: string) => href({ sort: k, dir: r.sort === k && r.dir === "desc" ? "asc" : "desc", page: undefined });

  return (
    <div className="max-w-[1320px] mx-auto">
      <PageHeader
        title="Filtre d'actions"
        sub={
          <>
            Trouvez des entreprises cotées selon vos critères : croissance, rentabilité, endettement. Le classement est un calcul à partir des comptes annuels publiés
            à la SEC, pas une recommandation d&apos;achat. Un terme vous échappe ? <Link href="/lexique" className="underline underline-offset-2 text-ink">Voir le lexique</Link>.
          </>
        }
      />
      {!r.universe ? (
        <Empty title="Donnée indisponible">Univers en cours de constitution, réessayez dans une minute.</Empty>
      ) : (
        <>
          <form action="/screener" className="flex flex-col sm:flex-row gap-2 mb-3">
            <input name="q" defaultValue={sp.q ?? ""} maxLength={300} placeholder="Ex. croissance du CA > 15 % et marge opérationnelle > 20 %" className="flex-1 h-11 px-3 rounded-md border border-line bg-bg text-[14.5px] focus:outline-none focus:border-ink" aria-label="Critères" />
            <button className="h-11 px-4 rounded-md bg-ink text-bg text-[14px]">Filtrer</button>
          </form>
          {!sp.q && !sp.f && (
            <div className="flex flex-wrap gap-2 mb-6 text-[12.5px]">
              {EXAMPLES.map((e) => (
                <Link key={e} href={href({ q: e })} className="px-2.5 h-7 flex items-center rounded-md border border-line text-ink-2 hover:text-ink hover:border-ink">{e}</Link>
              ))}
            </div>
          )}

          {(r.filters.length > 0 || r.nl || r.floor || sp.all === "1") && (
            <section className="mb-6 text-[13px]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-ink-3">Critères appliqués :</span>
                {r.criteria.map((c, i) => (
                  <Link key={i} href={withoutFilter(i)} title="Retirer ce critère" className="px-2 h-7 flex items-center gap-1.5 rounded-md bg-surface-2 hover:bg-surface-3">
                    {c} <span aria-hidden className="text-ink-3">×</span>
                  </Link>
                ))}
                {r.floor && (
                  <Link href={href({ all: "1", page: undefined })} title="Inclure toutes les tailles" className="px-2 h-7 flex items-center gap-1.5 rounded-md bg-surface-2 hover:bg-surface-3">
                    {r.floor} <span className="text-ink-3">par défaut</span> <span aria-hidden className="text-ink-3">×</span>
                  </Link>
                )}
                {!r.floor && sp.all === "1" && (
                  <Link href={href({ all: undefined, page: undefined })} className="text-ink-3 hover:text-ink underline underline-offset-2">Rétablir le seuil de CA</Link>
                )}
                {r.nl?.country && <span className="px-2 h-7 flex items-center rounded-md bg-surface-2">Région : {r.nl.country.region} (adresse déclarée à la SEC)</span>}
                {(sp.q || sp.f) && <Link href="/screener" className="text-ink-3 hover:text-ink underline underline-offset-2">Tout effacer</Link>}
              </div>
              {r.nl && r.nl.explanation.length > 0 && (
                <ul className="mt-2 text-[12px] text-ink-3 space-y-0.5">
                  {r.nl.explanation.map((e, i) => (
                    <li key={i}>« {e.triggers.join(" ")} » → {e.description}{e.note ? ` (${e.note})` : ""}</li>
                  ))}
                </ul>
              )}
              {r.nl && (r.nl.unsupported.length > 0 || r.nl.ignored.length > 0) && (
                <p className="mt-1 text-[12px] text-warn">
                  Non interprété : {[...r.nl.unsupported.map((u) => `« ${u.text} » (${u.reason})`), ...r.nl.ignored.map((w) => `« ${w} »`)].join(", ")}
                </p>
              )}
              {r.errors.map((e) => <p key={e} className="text-[12px] text-down mt-1">{e}</p>)}
            </section>
          )}

          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2 text-[12.5px] text-ink-2">
            <span>
              <strong className="text-ink">{r.total.toLocaleString("fr-FR")}</strong> sociétés sur {r.universe.toLocaleString("fr-FR")}
              {r.missingData.count > 0 && <> · {r.missingData.count.toLocaleString("fr-FR")} écartées faute de données (non comptées comme échecs)</>}
            </span>
            <span className="text-ink-3">
              Exercice {r.meta?.lastYear ?? "?"} · {r.meta ? `${r.meta.framesOk}/${r.meta.framesTotal} frames SEC` : ""} · constitué le {dateFr(r.computedAt, true)}
            </span>
          </div>

          <div className="overflow-x-auto scroll-thin rule-t">
            <table className="w-full text-[13px] num">
              <thead>
                <tr className="rule-b text-ink-3 text-left">
                  <th className="py-2 pr-3 font-normal sticky left-0 bg-bg min-w-[220px]"><Link href={sortLink("entityName")} className="hover:text-ink">Société</Link></th>
                  <th className="py-2 px-3 font-normal text-right"><Link href={sortLink("score")} className="hover:text-ink" title={r.score.disclaimer}>Score*</Link></th>
                  {COLS.map((k) => (
                    <th key={k} className="py-2 px-3 font-normal text-right whitespace-nowrap">
                      <Link href={sortLink(k)} className={`hover:text-ink ${r.sort === k ? "text-ink" : ""}`} title={METRIC_BY_KEY[k].formula}>{METRIC_BY_KEY[k].label.replace(" (dernière année)", "")}{r.sort === k ? (r.dir === "desc" ? " ↓" : " ↑") : ""}</Link>
                    </th>
                  ))}
                  <th className="py-2 pl-3 font-normal text-right"><Link href={sortLink("completeness")} className="hover:text-ink">Données</Link></th>
                </tr>
              </thead>
              <tbody>
                {r.rows.map((row) => <Row key={row.cik} row={row} />)}
              </tbody>
            </table>
          </div>
          {!r.rows.length && <p className="text-[13.5px] text-ink-2 py-6">Aucune société ne satisfait tous les critères avec des données publiées.</p>}

          {r.pageCount > 1 && (
            <nav className="flex items-center gap-3 mt-4 text-[13px]" aria-label="Pagination">
              {r.page > 1 && <Link href={href({ page: String(r.page - 1) })} className="hover:underline">← Précédent</Link>}
              <span className="text-ink-3">Page {r.page} / {r.pageCount}</span>
              {r.page < r.pageCount && <Link href={href({ page: String(r.page + 1) })} className="hover:underline">Suivant →</Link>}
            </nav>
          )}

          <section className="mt-10 pt-5 rule-t grid md:grid-cols-2 gap-8 text-[12.5px] text-ink-2 leading-relaxed">
            <div>
              <h2 className="font-medium text-ink mb-1">* Score de recherche</h2>
              <p>{r.score.disclaimer}</p>
              {r.score.notes.map((n) => <p key={n} className="mt-1 text-ink-3">{n}</p>)}
              <form action="/screener" className="mt-3 flex flex-wrap items-end gap-2">
                {sp.q && <input type="hidden" name="q" value={sp.q} />}
                {sp.f && <input type="hidden" name="f" value={sp.f} />}
                {COMPONENT_KEYS.map((k) => (
                  <label key={k} className="flex flex-col text-[11.5px] text-ink-3">
                    {COMPONENT_LABEL[k]}
                    <input name={`w_${k}`} type="number" min={0} max={1} step={0.05} defaultValue={r.score.weights[k]} className="w-20 h-8 px-2 rounded-md border border-line bg-bg text-ink text-[12.5px]" />
                  </label>
                ))}
                <WeightsSubmit />
              </form>
            </div>
            <div>
              <h2 className="font-medium text-ink mb-1">Méthode et limites</h2>
              <p className="whitespace-pre-line">{r.meta?.methodNote.slice(0, 1200)}</p>
            </div>
          </section>
        </>
      )}
    </div>
  );
}

function WeightsSubmit() {
  return <button className="h-8 px-3 rounded-md border border-line text-[12.5px] hover:border-ink">Appliquer</button>;
}

function Row({ row }: { row: ScreenerRow }) {
  return (
    <tr className="rule-b align-top">
      <td className="py-2 pr-3 font-sans sticky left-0 bg-bg">
        <div className="flex items-baseline">
        {row.ticker ? <Link href={`/companies/${row.ticker}`} className="font-mono text-[12px] mr-2 hover:underline shrink-0 inline-block min-w-6 py-0.5">{row.ticker}</Link> : null}
        <details className="min-w-0">
          <summary className="cursor-pointer list-none">
            <span className="text-[13px]">{row.name}</span>
            {row.loc && <span className="text-[11px] text-ink-3 ml-1.5">{row.loc.replace(/-$/, "")}</span>}
          </summary>
          <div className="mt-2 text-[11.5px] text-ink-2 space-y-1 max-w-[520px] font-sans">
            {COMPONENT_KEYS.map((k) => (
              <div key={k}>
                {COMPONENT_LABEL[k]} : {row.components[k]?.score != null ? `${row.components[k].score!.toFixed(0)} / 100 (poids ${(row.components[k].weightApplied * 100).toFixed(0)} %)` : <span className="text-ink-3">{row.components[k]?.reason ?? "non calculé"}</span>}
              </div>
            ))}
            <div className="pt-1 text-ink-3">Sources : frames XBRL SEC —{" "}
              {[...new Set(Object.values(row.metrics).flatMap((m) => m.inputs.map((i) => i.frameUrl)))].slice(0, 4).map((u, i) => (
                <a key={u} href={u} target="_blank" rel="noreferrer" className="underline underline-offset-2 mr-1">[{i + 1}]</a>
              ))}
            </div>
          </div>
        </details>
        </div>
      </td>
      <td className="py-2 px-3 text-right">{row.score != null ? row.score.toFixed(0) : <span className="text-ink-3 text-[11.5px] font-sans" title={row.scoreReason}>n.d.</span>}</td>
      {COLS.map((k) => {
        const m = row.metrics[k];
        const v = fmtMetric(k, m?.value ?? null);
        return (
          <td key={k} className="py-2 px-3 text-right whitespace-nowrap">
            {v != null ? <span title={`${m.period ?? ""}${m.inputs.length ? ` · ${m.inputs.map((i) => i.concept).join(", ")}` : ""}`} className={m.value! < 0 ? "text-down" : ""}>{v}</span> : <span className="text-ink-3" title={m?.reason ?? "Donnée indisponible"}>—</span>}
          </td>
        );
      })}
      <td className="py-2 pl-3 text-right text-ink-3">{row.completeness.available}/{row.completeness.total}</td>
    </tr>
  );
}
