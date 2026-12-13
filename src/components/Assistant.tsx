"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { X, MessageSquareText, ArrowUp, BookOpen, GitCompare, Search, Calculator, ShieldAlert, ExternalLink, AlertTriangle, CheckCircle2, NotebookPen } from "lucide-react";
import type { Answer, AnswerBlock, AssistantMode, Role } from "@/lib/ai-types";
import type { AssistantScope } from "./Shell";
import { SeriesChart, Legend } from "./charts";
import { useShell } from "./Shell";

const ROLE: Record<Role, { label: string; cls: string }> = {
  fact: { label: "Fait", cls: "bg-info-soft text-info" },
  calculation: { label: "Calcul", cls: "bg-up-soft text-up" },
  assumption: { label: "Hypothèse", cls: "bg-warn-soft text-warn" },
  interpretation: { label: "Interprétation", cls: "bg-accent-soft text-accent" },
  uncertainty: { label: "Limites", cls: "bg-surface-3 text-ink-2" },
};

const MODES: { id: AssistantMode; label: string; icon: typeof BookOpen; hint: string }[] = [
  { id: "explain", label: "Explain", icon: BookOpen, hint: "Expliquer une métrique ou une notion" },
  { id: "compare", label: "Compare", icon: GitCompare, hint: "Comparer sociétés ou périodes" },
  { id: "investigate", label: "Investigate", icon: Search, hint: "Approfondir un écart ou une anomalie" },
  { id: "model", label: "Model", icon: Calculator, hint: "Construire une simulation" },
  { id: "challenge", label: "Challenge", icon: ShieldAlert, hint: "Chercher ce qui invaliderait une thèse" },
];

type Turn = { q: string; mode: AssistantMode; answer?: Answer; error?: string };

export function Assistant({ open, initialQuestion, nonce, scope, onClose }: { open: boolean; initialQuestion?: string; nonce: number; scope: AssistantScope | null; onClose: () => void }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [q, setQ] = useState("");
  const [mode, setMode] = useState<AssistantMode>("auto");
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  const send = async (question: string, m: AssistantMode = mode) => {
    if (!question.trim() || busy) return;
    setBusy(true);
    setQ("");
    setTurns((t) => [...t, { q: question, mode: m }]);
    try {
      const r = await fetch("/api/ai/ask", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question, mode: m, ticker: scope?.ticker, documentIds: scope?.documentIds }) });
      const j = await r.json();
      setTurns((t) => t.map((x, i) => (i === t.length - 1 ? (r.ok ? { ...x, answer: j } : { ...x, error: j.error ?? "Erreur" }) : x)));
    } catch (e) {
      setTurns((t) => t.map((x, i) => (i === t.length - 1 ? { ...x, error: (e as Error).message } : x)));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (open && initialQuestion) void send(initialQuestion, "auto");
    else if (open) setTimeout(() => input.current?.focus(), 50);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nonce]);
  useEffect(() => {
    end.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [turns]);

  if (!open) return null;
  const scopeLabel = scope?.label ?? (scope?.ticker ? `${scope.companyName ?? scope.ticker}` : scope?.documentIds?.length ? `${scope.documentIds.length} document(s)` : null);
  const suggestions = scope?.ticker
    ? [`Analyse la situation financière de ${scope.companyName ?? scope.ticker} sur 10 ans`, `Explique pourquoi le free cash-flow et le résultat net de ${scope.ticker} évoluent différemment`, `Les marges de ${scope.ticker} se dégradent-elles malgré la croissance ?`]
    : scope?.documentIds?.length
      ? ["Comment l'endettement a-t-il évolué ?", "Quels sont les principaux risques mentionnés ?", "Quelles hypothèses de croissance le management présente-t-il ?"]
      : ["Compare Microsoft, Alphabet et Amazon sur la croissance, la rentabilité et la valorisation", "Analyse la situation financière d'ASML sur 5 ans", "Explique-moi le ROIC"];

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal aria-label="Assistant de recherche">
      <div className="absolute inset-0 bg-black/20" onClick={onClose} />
      <aside className="relative w-full sm:w-[min(720px,92vw)] h-full bg-bg border-l border-line flex flex-col shadow-[var(--shadow)] fade-in">
        <header className="h-14 flex items-center gap-3 px-5 border-b border-line">
          <MessageSquareText size={16} strokeWidth={1.75} />
          <div className="flex-1 min-w-0">
            <div className="text-[14px] font-medium">Assistant de recherche</div>
            {scopeLabel && <div className="text-[11.5px] text-ink-3 truncate">Contexte : {scopeLabel}</div>}
          </div>
          <button onClick={onClose} aria-label="Fermer" className="p-1.5 rounded-md hover:bg-surface-2"><X size={18} /></button>
        </header>

        <div className="flex-1 overflow-y-auto scroll-thin px-5 py-5 space-y-8">
          {!turns.length && (
            <div className="space-y-5">
              <p className="display text-[26px] leading-tight">Que voulez-vous comprendre ?</p>
              <p className="text-[13.5px] text-ink-2 leading-relaxed">Les réponses s’appuient uniquement sur les données connectées (SEC, BCE, FRED) et vos documents. Chaque élément est typé — fait, calcul, hypothèse, interprétation — et relié à sa source.</p>
              <div className="space-y-2">
                {suggestions.map((s) => (
                  <button key={s} onClick={() => send(s, "auto")} className="block w-full text-left px-4 py-3 rounded-md border border-line bg-surface hover:border-line-strong text-[14px] transition-colors">{s}</button>
                ))}
              </div>
            </div>
          )}
          {turns.map((t, i) => (
            <div key={i} className="space-y-4">
              <div className="flex justify-end"><div className="max-w-[85%] rounded-md bg-surface-2 px-4 py-2.5 text-[14.5px]">{t.q}{t.mode !== "auto" && <span className="ml-2 text-[11px] text-ink-3 uppercase tracking-wide">{t.mode}</span>}</div></div>
              {!t.answer && !t.error && <Thinking />}
              {t.error && <p className="text-down text-[14px]">{t.error}</p>}
              {t.answer && <AnswerView a={t.answer} onFollow={(f) => send(f, "auto")} />}
            </div>
          ))}
          <div ref={end} />
        </div>

        <footer className="border-t border-line p-3 space-y-2">
          <div className="flex gap-1.5 overflow-x-auto scroll-thin pb-0.5">
            {MODES.map((m) => {
              const I = m.icon;
              const on = mode === m.id;
              return (
                <button key={m.id} title={m.hint} onClick={() => setMode(on ? "auto" : m.id)} className={`shrink-0 flex items-center gap-1.5 h-7 px-2.5 rounded-full text-[12px] border transition-colors ${on ? "bg-ink text-bg border-ink" : "border-line text-ink-2 hover:border-line-strong"}`}>
                  <I size={13} /> {m.label}
                </button>
              );
            })}
          </div>
          <form onSubmit={(e) => { e.preventDefault(); void send(q); }} className="flex items-end gap-2 rounded-md border border-line bg-surface px-3 py-2 focus-within:border-accent transition-colors">
            <textarea ref={input} rows={1} maxLength={4000} aria-label="Question" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(q); } }} placeholder="Posez une question financière…" className="flex-1 resize-none bg-transparent outline-none text-[14.5px] max-h-40 py-1" />
            <button disabled={busy || !q.trim()} aria-label="Envoyer" className="h-8 w-8 rounded-lg bg-accent text-accent-ink flex items-center justify-center disabled:opacity-40"><ArrowUp size={16} /></button>
          </form>
          <p className="text-[11px] text-ink-3 px-1">Aide à l’analyse, pas un conseil en investissement personnalisé.</p>
        </footer>
      </aside>
    </div>
  );
}

function Thinking() {
  return (
    <div className="space-y-2" aria-live="polite">
      <div className="text-[12.5px] text-ink-3">Recherche dans les sources, calculs…</div>
      <div className="skeleton h-4 w-3/4" />
      <div className="skeleton h-4 w-2/3" />
      <div className="skeleton h-28 w-full" />
    </div>
  );
}

function Cites({ ids, a }: { ids: number[]; a: Answer }) {
  if (!ids.length) return null;
  return (
    <span className="inline-flex flex-wrap gap-1 ml-1 align-middle">
      {ids.slice(0, 8).map((id) => {
        const s = a.sources.find((x) => x.id === id);
        return (
          <a key={id} href={`#src-${a.answerId}-${id}`} title={s?.label} className="text-[10.5px] num px-1.5 rounded border border-line text-ink-2 hover:border-accent hover:text-accent no-underline">{id}</a>
        );
      })}
      {ids.length > 8 && <span className="text-[10.5px] text-ink-3">+{ids.length - 8}</span>}
    </span>
  );
}

function Block({ b, a }: { b: AnswerBlock; a: Answer }) {
  if (b.type === "text") {
    const r = ROLE[b.role];
    return (
      <div className="flex gap-3">
        <span className={`shrink-0 mt-0.5 h-5 px-1.5 rounded text-[10.5px] font-semibold uppercase tracking-wide flex items-center ${r.cls}`}>{r.label}</span>
        <div className="text-[14.5px] leading-relaxed whitespace-pre-line min-w-0">{b.text.replace(/\*\*(.+?)\*\*/g, "$1")}<Cites ids={b.cites} a={a} /></div>
      </div>
    );
  }
  if (b.type === "table") {
    return (
      <div>
        <div className="flex items-baseline justify-between gap-2 mb-1.5"><div className="text-[13px] font-medium">{b.title}</div><Cites ids={b.cites.slice(0, 6)} a={a} /></div>
        <div className="overflow-x-auto scroll-thin border border-line rounded-lg">
          <table className="w-full text-[12.5px] num">
            <thead className="bg-surface-2"><tr>{b.columns.map((c, i) => <th key={i} className={`px-2.5 py-1.5 font-medium text-ink-2 whitespace-nowrap ${i ? "text-right" : "text-left sticky left-0 bg-surface-2"}`}>{c}</th>)}</tr></thead>
            <tbody>
              {b.rows.map((r, i) => (
                <tr key={i} className="border-t border-line">
                  {r.map((c, j) => <td key={j} className={`px-2.5 py-1.5 whitespace-nowrap ${j ? "text-right" : "text-left sticky left-0 bg-bg font-medium"}`}>{c ?? "—"}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {b.note && <p className="text-[11.5px] text-ink-3 mt-1.5">{b.note}</p>}
      </div>
    );
  }
  return (
    <div>
      <div className="flex items-center justify-between mb-1"><div className="text-[13px] font-medium">{b.title}</div><Legend series={b.series} /></div>
      <SeriesChart labels={b.labels} kind={b.unit === "number" ? "number" : b.unit} currency={b.currency} height={200} series={b.series.map((s, i) => ({ key: `s${i}`, name: s.name, values: s.values, type: b.kind }))} compactAxis />
    </div>
  );
}

function AnswerView({ a, onFollow }: { a: Answer; onFollow: (q: string) => void }) {
  const { signedIn } = useShell();
  const [saved, setSaved] = useState(false);
  const save = async () => {
    const text = a.blocks.filter((b) => b.type === "text").map((b) => `[${ROLE[(b as { role: Role }).role].label}] ${(b as { text: string }).text}`).join("\n\n");
    const srcs = a.sources.map((s) => `${s.id}. ${s.label}${s.href ? ` — ${s.href}` : ""}`).join("\n");
    await fetch("/api/journal", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "note", title: `Analyse IA — ${a.question.slice(0, 120)}`, body: `${text}\n\nSources :\n${srcs}`, attachments: [{ type: "ai_answer", id: a.answerId, tickers: a.entities.tickers }] }) });
    setSaved(true);
  };
  return (
    <article className="space-y-5">
      <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
        <span className={`px-2 h-5 rounded-full flex items-center font-medium ${a.mode === "llm" ? "bg-accent-soft text-accent" : "bg-surface-2 text-ink-2"}`}>{a.mode === "llm" ? "Synthèse rédigée par IA, chiffres vérifiés" : "Mode recherche (déterministe)"}</span>
        {a.period && <span className="text-ink-3">Période : {a.period}</span>}
        {a.mode === "llm" && (a.verification.unverified.length ? <span className="flex items-center gap-1 text-warn"><AlertTriangle size={12} /> {a.verification.unverified.length} nombre(s) non vérifié(s)</span> : <span className="flex items-center gap-1 text-up"><CheckCircle2 size={12} /> {a.verification.checkedNumbers} nombres rapprochés des sources</span>)}
      </div>
      <h3 className="display text-[22px] leading-tight">{a.title}</h3>
      {a.warnings.map((w, i) => (
        <div key={i} className="flex gap-2 text-[12.5px] text-warn bg-warn-soft rounded-lg px-3 py-2"><AlertTriangle size={14} className="shrink-0 mt-0.5" />{w}</div>
      ))}
      <div className="space-y-5">{a.blocks.map((b, i) => <Block key={i} b={b} a={a} />)}</div>

      {a.sources.length > 0 && (
        <details className="group rounded-lg border border-line">
          <summary className="px-3 py-2 text-[12.5px] font-medium cursor-pointer select-none">Sources ({a.sources.length})</summary>
          <ol className="px-3 pb-3 space-y-1.5 text-[12.5px]">
            {a.sources.map((s) => (
              <li key={s.id} id={`src-${a.answerId}-${s.id}`} className="flex gap-2 scroll-mt-20">
                <span className="num text-ink-3 w-5 shrink-0 text-right">{s.id}.</span>
                <div className="min-w-0">
                  {s.href ? (
                    s.href.startsWith("/") ? <Link href={s.href} className="text-ink hover:text-accent underline decoration-line underline-offset-2">{s.label}</Link> : <a href={s.href} target="_blank" rel="noreferrer" className="text-ink hover:text-accent underline decoration-line underline-offset-2 inline-flex items-center gap-1">{s.label}<ExternalLink size={11} /></a>
                  ) : <span>{s.label}</span>}
                  {s.formula && <div className="text-ink-3">Formule : {s.formula}</div>}
                  {s.excerpt && <div className="text-ink-3 line-clamp-2">« {s.excerpt.replace(/\s+/g, " ").slice(0, 220)} »</div>}
                </div>
              </li>
            ))}
          </ol>
        </details>
      )}
      <div className="flex flex-wrap gap-2">
        {a.followUps.map((f) => <button key={f} onClick={() => onFollow(f)} className="text-left text-[12.5px] px-3 py-1.5 rounded-full border border-line hover:border-accent hover:text-accent transition-colors">{f}</button>)}
      </div>
      {signedIn && <button onClick={save} disabled={saved} className="flex items-center gap-1.5 text-[12.5px] text-ink-2 hover:text-ink disabled:text-up"><NotebookPen size={14} />{saved ? "Enregistré dans le journal" : "Enregistrer dans le journal de recherche"}</button>}
    </article>
  );
}
