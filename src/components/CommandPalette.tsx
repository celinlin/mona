"use client";
import { Command } from "cmdk";
import { useEffect, useRef, useState } from "react";
import { Building2, FileText, CornerDownLeft } from "lucide-react";
import { NAV } from "./Shell";

type Result = {
  companies: { ticker: string; name: string; exchange: string | null }[];
  documents: { id: number; filename: string; issuer: string | null; doc_type: string | null; fiscal_year: number | null }[];
};

export function CommandPalette({ open, onClose, onAsk, navigate }: { open: boolean; onClose: () => void; onAsk: (q: string) => void; navigate: (href: string) => void }) {
  const [q, setQ] = useState("");
  const [res, setRes] = useState<Result>({ companies: [], documents: [] });
  const [loading, setLoading] = useState(false);
  const ctl = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open) setQ("");
  }, [open]);
  useEffect(() => {
    if (!q.trim()) {
      setRes({ companies: [], documents: [] });
      return;
    }
    ctl.current?.abort();
    const c = new AbortController();
    ctl.current = c;
    setLoading(true);
    const t = setTimeout(() => {
      fetch(`/api/search?q=${encodeURIComponent(q)}`, { signal: c.signal })
        .then((r) => r.json())
        .then((j) => setRes(j))
        .catch(() => undefined)
        .finally(() => setLoading(false));
    }, 120);
    return () => clearTimeout(t);
  }, [q]);

  if (!open) return null;
  const item = "flex items-center gap-3 px-3 h-11 rounded-lg text-[14px] cursor-pointer data-[selected=true]:bg-surface-2 text-ink-2 data-[selected=true]:text-ink";
  const looksLikeQuestion = q.trim().split(/\s+/).length >= 3;

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center pt-[12vh] px-4" role="dialog" aria-modal aria-label="Palette de commandes">
      <div className="absolute inset-0 bg-black/25" onClick={onClose} />
      <Command label="Recherche globale" shouldFilter={false} className="relative w-full max-w-[620px] panel shadow-[var(--shadow)] overflow-hidden fade-in" onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <Command.Input
          autoFocus
          value={q}
          onValueChange={setQ}
          placeholder="Société, ticker, document, commande… ou posez une question"
          className="w-full h-14 px-5 bg-transparent border-b border-line text-[16px] outline-none placeholder:text-ink-3"
        />
        <Command.List className="max-h-[56vh] overflow-y-auto scroll-thin p-2">
          {q.trim() && (
            <Command.Group heading={<span className="eyebrow px-2">Assistant</span>}>
              <Command.Item value={`ask:${q}`} onSelect={() => onAsk(q)} className={item}>
                <span className="text-[11px] font-semibold text-ink-3 w-4">?</span>
                <span className="flex-1 truncate">{looksLikeQuestion ? q : `Analyser « ${q} »`}</span>
                <CornerDownLeft size={14} className="text-ink-3" />
              </Command.Item>
            </Command.Group>
          )}
          {res.companies.length > 0 && (
            <Command.Group heading={<span className="eyebrow px-2">Entreprises</span>}>
              {res.companies.map((c) => (
                <Command.Item key={c.ticker} value={`co:${c.ticker}`} onSelect={() => navigate(`/companies/${encodeURIComponent(c.ticker)}`)} className={item}>
                  <Building2 size={16} />
                  <span className="font-mono text-[12.5px] w-20 truncate text-ink">{c.ticker.length > 12 ? "LEI" : c.ticker}</span>
                  <span className="flex-1 truncate">{c.name}</span>
                  <span className="text-[12px] text-ink-3">{c.exchange}</span>
                </Command.Item>
              ))}
            </Command.Group>
          )}
          {res.documents.length > 0 && (
            <Command.Group heading={<span className="eyebrow px-2">Documents</span>}>
              {res.documents.map((d) => (
                <Command.Item key={d.id} value={`doc:${d.id}`} onSelect={() => navigate(`/research/documents/${d.id}`)} className={item}>
                  <FileText size={16} />
                  <span className="flex-1 truncate">{d.filename}</span>
                  <span className="text-[12px] text-ink-3">{[d.issuer, d.fiscal_year].filter(Boolean).join(" · ")}</span>
                </Command.Item>
              ))}
            </Command.Group>
          )}
          <Command.Group heading={<span className="eyebrow px-2">Aller à</span>}>
            {NAV.filter((n) => !q || n.hint.toLowerCase().includes(q.toLowerCase()) || n.label.toLowerCase().includes(q.toLowerCase())).map((n) => {
              const Icon = n.icon;
              return (
                <Command.Item key={n.href} value={`nav:${n.href}`} onSelect={() => navigate(n.href)} className={item}>
                  <Icon size={16} />
                  <span className="flex-1">{n.label}</span>
                </Command.Item>
              );
            })}
          </Command.Group>
          {loading && <div className="px-3 py-2 text-[12px] text-ink-3">Recherche…</div>}
          <Command.Empty className="px-3 py-6 text-center text-[13px] text-ink-3">Aucun résultat.</Command.Empty>
        </Command.List>
        <div className="border-t border-line px-4 h-9 flex items-center gap-4 text-[11.5px] text-ink-3">
          <span>↑↓ naviguer</span><span>↵ ouvrir</span><span>Échap fermer</span><span className="ml-auto">⌘J assistant</span>
        </div>
      </Command>
    </div>
  );
}
