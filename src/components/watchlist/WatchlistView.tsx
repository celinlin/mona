"use client";
import { Fragment, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bell, Trash2, Plus, ExternalLink } from "lucide-react";
import { fmt, dateFr, ago, type Kind } from "@/lib/format";
import { Empty, Badge } from "../ui";

type V = { v: number | null; p: string } | null;
export type WatchRow = { ticker: string; name: string; currency: string | null; group: string; note: string | null; addedAt: string; revenue: V; growth: V; opMargin: V; fcfMargin: V; roic: V; ndEbitda: V; lastFiling: { label: string; date: string; url: string } | null; rules: { id: number; metric: string; op: string; value: number; label?: string }[] };
type Alert = { id: number; kind: string; title: string; body: string | null; source_url: string | null; created_at: string; read_at: string | null; ticker: string | null };

const RULE_METRICS: { key: string; label: string; kind: Kind }[] = [
  { key: "revenue_growth", label: "Croissance du CA", kind: "pct" },
  { key: "operating_margin", label: "Marge opérationnelle", kind: "pct" },
  { key: "fcf_margin", label: "Marge de FCF", kind: "pct" },
  { key: "roic", label: "ROIC", kind: "pct" },
  { key: "net_debt_to_ebitda", label: "Dette nette / EBITDA", kind: "x" },
  { key: "current_ratio", label: "Liquidité générale", kind: "x" },
];

export function WatchlistView({ rows, alerts }: { rows: WatchRow[]; alerts: Alert[] }) {
  const router = useRouter();
  const [editing, setEditing] = useState<string | null>(null);
  const [rule, setRule] = useState({ metric: "operating_margin", op: ">=", value: "" });
  const groups = [...new Set(rows.map((r) => r.group))];
  const post = async (url: string, body: unknown) => {
    await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    router.refresh();
  };
  const cell = (x: V, k: Kind, cur?: string | null) => (x?.v == null ? <span className="text-ink-3">—</span> : <span title={x.p}>{fmt(x.v, k, cur)}</span>);
  return (
    <div className="space-y-12">
      {!rows.length ? (
        <Empty title="Aucune société suivie" action={<Link href="/companies" className="h-9 px-3 rounded-md bg-ink text-bg text-[13px] flex items-center">Trouver une société</Link>}>Depuis une fiche entreprise, cliquez sur « Suivre ».</Empty>
      ) : (
        groups.map((g) => (
          <section key={g}>
            <h2 className="display text-[22px] mb-3">{g}</h2>
            <div className="overflow-x-auto scroll-thin rule-t">
              <table className="w-full text-[13px] num">
                <thead><tr className="border-b border-line text-ink-2">
                  <th className="sticky left-0 bg-surface text-left px-3 py-2 font-medium min-w-[180px]">Société</th>
                  <th className="text-right px-3 py-2 font-medium">CA (TTM)</th><th className="text-right px-3 py-2 font-medium">Croissance</th><th className="text-right px-3 py-2 font-medium">Marge op.</th><th className="text-right px-3 py-2 font-medium">Marge FCF</th><th className="text-right px-3 py-2 font-medium">ROIC</th><th className="text-right px-3 py-2 font-medium">DN/EBITDA</th><th className="text-left px-3 py-2 font-medium">Dernière publication</th><th />
                </tr></thead>
                <tbody>
                  {rows.filter((r) => r.group === g).map((r) => (
                    <Fragment key={r.ticker}>
                      <tr className="border-b border-line last:border-0 hover:bg-surface-2/50">
                        <td className="sticky left-0 bg-surface px-3 py-2"><Link href={`/companies/${r.ticker}`} className="hover:text-accent"><span className="font-mono">{r.ticker}</span> <span className="text-ink-2 font-sans">{r.name}</span></Link>{r.note && <div className="text-[11.5px] text-ink-3 font-sans truncate max-w-[260px]">{r.note}</div>}</td>
                        <td className="text-right px-3 py-2">{cell(r.revenue, "currency", r.currency)}</td>
                        <td className="text-right px-3 py-2">{cell(r.growth, "pct")}</td>
                        <td className="text-right px-3 py-2">{cell(r.opMargin, "pct")}</td>
                        <td className="text-right px-3 py-2">{cell(r.fcfMargin, "pct")}</td>
                        <td className="text-right px-3 py-2">{cell(r.roic, "pct")}</td>
                        <td className="text-right px-3 py-2">{cell(r.ndEbitda, "x")}</td>
                        <td className="px-3 py-2 font-sans text-[12.5px]">{r.lastFiling ? <a href={r.lastFiling.url} target="_blank" rel="noreferrer" className="hover:text-accent">{r.lastFiling.label} <span className="text-ink-3">· {dateFr(r.lastFiling.date)}</span></a> : "—"}</td>
                        <td className="px-2 py-2 whitespace-nowrap text-right">
                          <button onClick={() => setEditing(editing === r.ticker ? null : r.ticker)} className="p-1.5 text-ink-3 hover:text-ink" aria-label="Alertes et notes"><Bell size={14} />{r.rules.length > 0 && <span className="text-[10px] ml-0.5">{r.rules.length}</span>}</button>
                          <button onClick={() => confirm(`Retirer ${r.ticker} de la watchlist ?`) && post("/api/watchlist", { ticker: r.ticker, action: "remove" })} className="p-1.5 text-ink-3 hover:text-down" aria-label="Retirer"><Trash2 size={14} /></button>
                        </td>
                      </tr>
                      {editing === r.ticker && (
                        <tr key={r.ticker + "-edit"} className="bg-surface-2/40 border-b border-line">
                          <td colSpan={9} className="px-4 py-4 font-sans">
                            <div className="grid md:grid-cols-2 gap-6">
                              <form onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); void post("/api/watchlist", { ticker: r.ticker, action: "update", group: String(f.get("group")), note: String(f.get("note")) }); setEditing(null); }} className="space-y-2">
                                <div className="text-[12px] font-medium">Thèse / groupe et note</div>
                                <input name="group" defaultValue={r.group} required maxLength={60} aria-label="Groupe" className="w-full h-9 px-2.5 rounded-md border border-line bg-surface text-[13px]" />
                                <textarea name="note" defaultValue={r.note ?? ""} maxLength={2000} aria-label="Note" rows={2} className="w-full px-2.5 py-1.5 rounded-md border border-line bg-surface text-[13px]" />
                                <button className="h-8 px-3 rounded-md bg-ink text-bg text-[12.5px]">Enregistrer</button>
                              </form>
                              <div className="space-y-2">
                                <div className="text-[12px] font-medium">Alerte sur critère (vérifiée à chaque recalcul)</div>
                                {r.rules.map((x) => <div key={x.id} className="text-[12.5px] text-ink-2">• {x.label ?? `${x.metric} ${x.op} ${x.value}`}</div>)}
                                <div className="flex flex-wrap gap-2">
                                  <select value={rule.metric} onChange={(e) => setRule({ ...rule, metric: e.target.value })} className="h-9 px-2 rounded-md border border-line bg-surface text-[13px]">{RULE_METRICS.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}</select>
                                  <select value={rule.op} onChange={(e) => setRule({ ...rule, op: e.target.value })} className="h-9 px-2 rounded-md border border-line bg-surface text-[13px]"><option value=">=">≥</option><option value="<=">≤</option></select>
                                  <input value={rule.value} onChange={(e) => setRule({ ...rule, value: e.target.value })} inputMode="decimal" aria-label="Seuil" aria-invalid={rule.value !== "" && !Number.isFinite(Number(rule.value.replace(",", ".")))} placeholder={RULE_METRICS.find((m) => m.key === rule.metric)?.kind === "pct" ? "ex. 20 (%)" : "ex. 2,5"} className="w-28 h-9 px-2 rounded-md border border-line bg-surface text-[13px]" />
                                  <button onClick={() => { const m = RULE_METRICS.find((x) => x.key === rule.metric)!; const raw = Number(rule.value.replace(",", ".")); if (!Number.isFinite(raw)) return; const value = m.kind === "pct" ? raw / 100 : raw; void post("/api/alerts", { action: "rule", ticker: r.ticker, metric: m.key, op: rule.op, value, label: `${m.label} ${rule.op === ">=" ? "≥" : "≤"} ${rule.value}${m.kind === "pct" ? " %" : "×"}` }); setRule({ ...rule, value: "" }); }} className="h-9 px-3 rounded-md border border-line bg-surface text-[13px] inline-flex items-center gap-1"><Plus size={13} /> Ajouter</button>
                                </div>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ))
      )}

      <section id="alertes" className="scroll-mt-20">
        <div className="flex items-baseline justify-between mb-3 border-b border-line pb-2">
          <h2 className="display text-[22px]">Alertes</h2>
          {alerts.some((a) => !a.read_at) && <button onClick={() => post("/api/alerts", { action: "read_all" })} className="text-[12.5px] text-ink-3 hover:text-ink">Tout marquer comme lu</button>}
        </div>
        {alerts.length ? (
          <ul className="divide-y divide-line">
            {alerts.map((a) => (
              <li key={a.id} className="py-3 flex gap-3">
                <span className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${a.read_at ? "bg-line-strong" : "bg-accent"}`} />
                <div className="flex-1 min-w-0">
                  <div className="text-[14px]">{a.title} <Badge>{a.kind === "filing" ? "publication" : a.kind === "metric" ? "métrique" : "critère"}</Badge></div>
                  {a.body && <div className="text-[12.5px] text-ink-2">{a.body}</div>}
                  <div className="text-[11.5px] text-ink-3 mt-0.5">{ago(a.created_at)}{a.source_url && <> · {a.source_url.startsWith("/") ? <Link href={a.source_url} className="hover:text-accent">voir</Link> : <a href={a.source_url} target="_blank" rel="noreferrer" className="hover:text-accent inline-flex items-center gap-0.5">source <ExternalLink size={10} /></a>}</>}</div>
                </div>
              </li>
            ))}
          </ul>
        ) : <p className="text-[13.5px] text-ink-3">Aucune alerte. Elles apparaissent lorsqu’une société suivie publie (10-K, 10-Q, 20-F, 8-K importants), lorsqu’un free cash-flow varie de plus de 25 %, ou lorsqu’un de vos critères n’est plus respecté. Canal : notifications dans l’application (e-mail/push prévus en phase 2).</p>}
      </section>
    </div>
  );
}
