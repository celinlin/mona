"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Search, Loader2 } from "lucide-react";

export function CompanySearch({ onPick, placeholder = "Rechercher une société — Microsoft, LVMH, ASML, TotalEnergies…" }: { onPick?: (t: string) => void; placeholder?: string }) {
  const [q, setQ] = useState("");
  const [res, setRes] = useState<{ ticker: string; name: string; exchange: string | null }[]>([]);
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState(0);
  const router = useRouter();
  useEffect(() => {
    if (!q.trim()) {
      setRes([]);
      return;
    }
    setBusy(true);
    const t = setTimeout(() => fetch(`/api/search?q=${encodeURIComponent(q)}`).then((r) => r.json()).then((j) => { setRes(j.companies ?? []); setActive(0); }).finally(() => setBusy(false)), 120);
    return () => clearTimeout(t);
  }, [q]);
  const pick = (t: string) => { setQ(""); setRes([]); if (onPick) onPick(t); else router.push(`/companies/${encodeURIComponent(t)}`); };
  return (
    <div className="relative">
      <div className="flex items-center gap-3 h-14 px-4 rounded-md border border-line bg-surface focus-within:border-accent shadow-[var(--shadow)]">
        {busy ? <Loader2 size={18} className="animate-spin text-ink-3" /> : <Search size={18} className="text-ink-3" />}
        <input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "ArrowDown") setActive((a) => Math.min(a + 1, res.length - 1)); if (e.key === "ArrowUp") setActive((a) => Math.max(a - 1, 0)); if (e.key === "Enter" && res[active]) pick(res[active].ticker); }} placeholder={placeholder} className="flex-1 bg-transparent outline-none text-[16px]" aria-label="Rechercher une société" />
      </div>
      {res.length > 0 && (
        <ul className="absolute z-30 left-0 right-0 mt-2 panel shadow-[var(--shadow)] p-1.5 max-h-[50vh] overflow-y-auto" role="listbox">
          {res.map((c, i) => (
            <li key={c.ticker} role="option" aria-selected={i === active}>
              <button onMouseEnter={() => setActive(i)} onClick={() => pick(c.ticker)} className={`w-full flex items-center gap-3 px-3 h-11 rounded-lg text-left ${i === active ? "bg-surface-2" : ""}`}>
                <span className="font-mono text-[12.5px] w-20 truncate">{c.ticker.length > 12 ? "LEI" : c.ticker}</span>
                <span className="flex-1 truncate text-[14px]">{c.name}</span>
                <span className="text-[12px] text-ink-3">{c.exchange}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
