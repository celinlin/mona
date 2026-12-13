"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Trash2, CheckCircle2, XCircle, CircleDot, CalendarClock } from "lucide-react";
import { dateFr } from "@/lib/format";

export type JournalEntry = { id: number; kind: string; title: string; body: string; status: string; review_at: string | null; created_at: string; updated_at: string; company_id?: number | null; ticker?: string | null };

export const KINDS: Record<string, { label: string; cls: string }> = {
  thesis: { label: "Pourquoi je m’y intéresse", cls: "text-accent" },
  pro: { label: "Argument favorable", cls: "text-up" },
  risk: { label: "Risque identifié", cls: "text-down" },
  question: { label: "Question ouverte", cls: "text-info" },
  watch: { label: "À surveiller", cls: "text-warn" },
  note: { label: "Note / analyse", cls: "text-ink-2" },
  review: { label: "Révision de l’analyse", cls: "text-ink" },
};
const STATUS: Record<string, { label: string; icon: typeof CircleDot; cls: string }> = {
  open: { label: "En cours", icon: CircleDot, cls: "text-ink-3" },
  confirmed: { label: "Confirmée", icon: CheckCircle2, cls: "text-up" },
  invalidated: { label: "Invalidée", icon: XCircle, cls: "text-down" },
  closed: { label: "Close", icon: CheckCircle2, cls: "text-ink-3" },
};

export function JournalPanel({ companyId, entries, companyName, showCompany }: { companyId: number | null; entries: JournalEntry[]; companyName?: string; showCompany?: boolean }) {
  const router = useRouter();
  const [kind, setKind] = useState("thesis");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [review, setReview] = useState("");
  const [filter, setFilter] = useState<string>("all");
  const save = async (payload: Record<string, unknown>) => {
    await fetch("/api/journal", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    router.refresh();
  };
  const due = entries.filter((e) => e.review_at && e.review_at <= new Date().toISOString().slice(0, 10) && e.status === "open");
  const shown = entries.filter((e) => filter === "all" || e.kind === filter);
  return (
    <div className="grid lg:grid-cols-[380px_1fr] gap-10">
      <form onSubmit={async (e) => { e.preventDefault(); if (!title.trim()) return; await save({ companyId, kind, title, body, reviewAt: review || null }); setTitle(""); setBody(""); setReview(""); }} className="space-y-3 lg:sticky lg:top-32 self-start">
        <div className="eyebrow">Nouvelle entrée{companyName ? ` · ${companyName}` : ""}</div>
        <select value={kind} onChange={(e) => setKind(e.target.value)} className="w-full h-10 px-3 rounded-lg border border-line bg-surface text-[14px]">
          {Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
        <input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} aria-label="Titre de l’entrée" placeholder="Hypothèse, argument, question…" className="w-full h-10 px-3 rounded-lg border border-line bg-surface text-[14px]" />
        <textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={20000} aria-label="Développement" rows={5} placeholder="Développez, citez vos sources (métrique, document p. X)…" className="w-full px-3 py-2 rounded-lg border border-line bg-surface text-[14px] resize-y" />
        <label className="flex items-center gap-2 text-[13px] text-ink-2"><CalendarClock size={14} /> Revoir le <input type="date" value={review} onChange={(e) => setReview(e.target.value)} className="h-8 px-2 rounded-md border border-line bg-surface" /></label>
        <button className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg bg-ink text-bg text-[13px] font-medium"><Plus size={14} /> Ajouter</button>
        <p className="text-[11.5px] text-ink-3">Fixez une date de revue pour vérifier plus tard si l’hypothèse s’est réalisée.</p>
      </form>
      <div>
        {due.length > 0 && <div className="mb-4 rounded-lg bg-warn-soft text-warn px-3 py-2 text-[13px]">{due.length} hypothèse(s) arrivée(s) à échéance de revue : confirmez-les ou invalidez-les.</div>}
        <div className="flex gap-1.5 flex-wrap mb-4">
          {["all", ...Object.keys(KINDS)].map((k) => <button key={k} onClick={() => setFilter(k)} className={`h-7 px-2.5 rounded-full text-[12px] border ${filter === k ? "bg-ink text-bg border-ink" : "border-line text-ink-2"}`}>{k === "all" ? "Tout" : KINDS[k].label}</button>)}
        </div>
        {!shown.length && <p className="text-[14px] text-ink-3">Aucune entrée. Commencez par écrire pourquoi cette société vous intéresse.</p>}
        <ol className="relative border-l border-line ml-1.5 space-y-6">
          {shown.map((e) => {
            const St = STATUS[e.status] ?? STATUS.open;
            return (
              <li key={e.id} className="pl-5 relative">
                <span className="absolute -left-[5px] top-1.5 w-2.5 h-2.5 rounded-full bg-bg border-2 border-line-strong" />
                <div className="flex flex-wrap items-center gap-x-2 text-[11.5px]">
                  <span className={`font-semibold uppercase tracking-wide ${KINDS[e.kind]?.cls}`}>{KINDS[e.kind]?.label ?? e.kind}</span>
                  <span className="text-ink-3">{dateFr(e.created_at)}</span>
                  {showCompany && e.ticker && <a href={`/companies/${e.ticker}`} className="font-mono text-ink-2 hover:text-accent">{e.ticker}</a>}
                  {e.review_at && <span className="text-ink-3">· revue le {dateFr(e.review_at)}</span>}
                </div>
                <div className="text-[15px] font-medium mt-0.5">{e.title}</div>
                {e.body && <div className="text-[13.5px] text-ink-2 whitespace-pre-line mt-1 leading-relaxed">{e.body.length > 1200 ? e.body.slice(0, 1200) + "…" : e.body}</div>}
                <div className="flex flex-wrap items-center gap-3 mt-2 text-[12px]">
                  <span className={`inline-flex items-center gap-1 ${St.cls}`}><St.icon size={13} />{St.label}</span>
                  {["thesis", "pro", "risk", "question", "watch"].includes(e.kind) && e.status === "open" && (
                    <>
                      <button onClick={() => save({ ...e, reviewAt: e.review_at, status: "confirmed" })} className="text-ink-3 hover:text-up">Confirmer</button>
                      <button onClick={() => save({ ...e, reviewAt: e.review_at, status: "invalidated" })} className="text-ink-3 hover:text-down">Invalider</button>
                    </>
                  )}
                  <button onClick={() => confirm("Supprimer cette entrée ?") && save({ id: e.id, kind: e.kind, title: e.title, delete: true })} className="text-ink-3 hover:text-down ml-auto" aria-label="Supprimer"><Trash2 size={13} /></button>
                </div>
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}
