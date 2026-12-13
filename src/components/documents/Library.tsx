"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Upload, Link2, Search, MessageSquareText, GitCompare, Trash2, Loader2, AlertTriangle, CheckCircle2, ScanText, FileText, FileSpreadsheet, Presentation, FileCode2 } from "lucide-react";
import type { DocumentListItem, LibraryHit } from "@/lib/server/documents/types";
import { useShell } from "../Shell";
import { Badge, Empty } from "../ui";
import { dateFr } from "@/lib/format";

const STAGE: Record<string, string> = { parsing: "Lecture", classifying: "Classification", extracting: "Extraction", indexing: "Indexation" };
const icon = (ext: string) => (["xlsx", "csv", "tsv"].includes(ext) ? FileSpreadsheet : ext === "pptx" ? Presentation : ["html", "htm", "xhtml"].includes(ext) ? FileCode2 : FileText);

export function Library({ docs, hits, q, typeLabels, companies, directUpload }: { docs: DocumentListItem[]; hits: LibraryHit[] | null; q: string; typeLabels: Record<string, string>; companies: { id: number; ticker: string; name: string }[]; directUpload: boolean }) {
  const router = useRouter();
  const { askAssistant } = useShell();
  const [sel, setSel] = useState<number[]>([]);
  const [drag, setDrag] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [report, setReport] = useState<{ filename: string; error?: string; duplicateOf?: number }[]>([]);
  const [url, setUrl] = useState("");
  const [query, setQuery] = useState(q);
  const [fType, setFType] = useState("");
  const [fYear, setFYear] = useState("");
  const [fCo, setFCo] = useState("");
  const [fFolder, setFFolder] = useState("");
  const file = useRef<HTMLInputElement>(null);

  const pending = docs.some((d) => d.status === "queued" || d.status === "processing");
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => router.refresh(), 2500);
    return () => clearInterval(t);
  }, [pending, router]);

  const upload = async (files: FileList | File[]) => {
    const arr = Array.from(files);
    if (!arr.length) return;
    setUploading(true);
    setReport([]);
    const all: typeof report = [];
    if (directUpload) {
      // private bucket: the browser uploads straight to Supabase Storage with a one-time signed URL,
      // then the server validates the stored object (magic bytes, size) and registers it.
      for (const f of arr) {
        try {
          const sig = await fetch(`/api/documents/upload-url?name=${encodeURIComponent(f.name)}&size=${f.size}`).then((r) => r.json());
          if (sig.error) throw new Error(sig.error);
          const put = await fetch(sig.url, { method: "PUT", headers: { "Content-Type": f.type || "application/octet-stream" }, body: f });
          if (!put.ok) throw new Error(`Envoi refusé (HTTP ${put.status})`);
          const reg = await fetch("/api/documents/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: sig.key, filename: f.name, mime: f.type, folder: fFolder || undefined }) }).then((r) => r.json());
          all.push(reg.error ? { filename: f.name, error: reg.error } : { filename: f.name, duplicateOf: reg.duplicateOf });
        } catch (e) {
          all.push({ filename: f.name, error: (e as Error).message });
        }
      }
    } else {
      // batches keep request bodies reasonable
      for (let i = 0; i < arr.length; i += 10) {
        const fd = new FormData();
        arr.slice(i, i + 10).forEach((f) => fd.append("files", f));
        if (fFolder) fd.append("folder", fFolder);
        const r = await fetch("/api/documents", { method: "POST", body: fd });
        const j = await r.json().catch(() => ({ results: arr.slice(i, i + 10).map((f) => ({ filename: f.name, error: "Échec de l’envoi" })) }));
        all.push(...(j.results ?? [{ filename: "envoi", error: j.error }]));
      }
    }
    setReport(all);
    setUploading(false);
    router.refresh();
  };

  const importUrl = async () => {
    if (!url.trim()) return;
    if (!/^https?:\/\/[^\s/]+\.[^\s]+$/i.test(url.trim())) {
      setReport([{ filename: url, error: "Adresse invalide : saisissez une URL complète commençant par https://" }]);
      return;
    }
    setUploading(true);
    const r = await fetch("/api/documents/url", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url }) });
    const j = await r.json();
    setReport([{ filename: url, error: r.ok ? undefined : j.error, duplicateOf: j.duplicateOf }]);
    setUploading(false);
    if (r.ok) setUrl("");
    router.refresh();
  };

  const years = useMemo(() => [...new Set(docs.map((d) => d.fiscalYear).filter(Boolean))].sort().reverse() as number[], [docs]);
  const types = useMemo(() => [...new Set(docs.map((d) => d.docType).filter(Boolean))] as string[], [docs]);
  const folders = useMemo(() => [...new Set(docs.map((d) => d.folder))], [docs]);
  const hitIds = hits ? new Set(hits.map((h) => h.documentId)) : null;
  const shown = docs.filter((d) => (!fType || d.docType === fType) && (!fYear || String(d.fiscalYear) === fYear) && (!fCo || String(d.companyId) === fCo) && (!fFolder || d.folder === fFolder) && (!hitIds || hitIds.has(d.id)));
  const toggle = (id: number) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const selectedDocs = docs.filter((d) => sel.includes(d.id));
  const counts = { ready: docs.filter((d) => d.status === "ready").length, pending: docs.filter((d) => d.status === "queued" || d.status === "processing").length, issues: docs.filter((d) => d.status === "error" || d.status === "needs_ocr").length };

  const remove = async () => {
    if (!confirm(`Supprimer définitivement ${sel.length} document(s) et leurs index ?`)) return;
    for (const id of sel) await fetch(`/api/documents/${id}`, { method: "DELETE" });
    setSel([]);
    router.refresh();
  };

  const field = "h-9 px-2.5 rounded-md border border-line bg-surface text-[13px]";
  return (
    <div className="space-y-8">
      {/* Import */}
      <div className="grid lg:grid-cols-[1.4fr_1fr] gap-4">
        <div
          onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); void upload(e.dataTransfer.files); }}
          onClick={() => file.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => e.key === "Enter" && file.current?.click()}
          className={`cursor-pointer rounded-md border-2 border-dashed px-6 py-8 flex items-center gap-5 transition-colors ${drag ? "border-accent bg-accent-soft" : "border-line-strong hover:border-ink-3 bg-surface"}`}
        >
          {uploading ? <Loader2 className="animate-spin text-accent" size={28} /> : <Upload size={28} className="text-ink-3" />}
          <div>
            <div className="text-[15px] font-medium">{uploading ? "Envoi en cours…" : "Déposez des fichiers ou cliquez pour importer"}</div>
            <div className="text-[12.5px] text-ink-3 mt-0.5">PDF, XLSX, CSV/TSV, DOCX, PPTX, HTML, iXBRL, TXT — jusqu’à 60 Mo par fichier, 200 fichiers par envoi.</div>
          </div>
          <input ref={file} type="file" multiple hidden accept=".pdf,.xlsx,.xls,.csv,.tsv,.docx,.pptx,.html,.htm,.xhtml,.txt,.md" onChange={(e) => { if (e.target.files) void upload(e.target.files); e.target.value = ""; }} />
        </div>
        <div className="rounded-md border border-line bg-surface p-4 flex flex-col justify-center gap-2">
          <div className="text-[13px] font-medium flex items-center gap-1.5"><Link2 size={14} /> Importer depuis une URL publique</div>
          <div className="flex gap-2">
            <input type="url" inputMode="url" maxLength={2000} aria-label="URL du document" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…/rapport-annuel-2025.pdf" className={`${field} flex-1 min-w-0`} />
            <button onClick={importUrl} disabled={uploading} className="h-9 px-3 rounded-md bg-ink text-bg text-[13px]">Importer</button>
          </div>
          <div className="text-[11.5px] text-ink-3">Uniquement des rapports dont la réutilisation est autorisée. Les dépôts SEC s’importent en un clic depuis la fiche entreprise.</div>
        </div>
      </div>
      {report.length > 0 && (
        <ul className="text-[12.5px] space-y-1">
          {report.map((r, i) => (
            <li key={i} className={`flex gap-2 ${r.error ? "text-down" : "text-ink-2"}`}>
              {r.error ? <AlertTriangle size={13} className="mt-0.5" /> : <CheckCircle2 size={13} className="mt-0.5 text-up" />}
              <span className="truncate">{r.filename}</span>
              <span>{r.error ?? (r.duplicateOf ? `— doublon détecté (document #${r.duplicateOf}), non réimporté` : "— en file d’analyse")}</span>
            </li>
          ))}
        </ul>
      )}

      {/* Search + filters */}
      <div className="flex flex-col lg:flex-row gap-3 lg:items-center">
        <form onSubmit={(e) => { e.preventDefault(); router.push(`/research${query ? `?q=${encodeURIComponent(query)}` : ""}`); }} className="flex-1 flex items-center gap-2 h-10 px-3 rounded-md border border-line bg-surface focus-within:border-accent">
          <Search size={15} className="text-ink-3" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Recherche plein texte dans tous vos documents…" className="flex-1 bg-transparent outline-none text-[14px]" />
          {q && <button type="button" onClick={() => { setQuery(""); router.push("/research"); }} className="text-[12px] text-ink-3">Effacer</button>}
        </form>
        <div className="flex flex-wrap gap-2">
          <select value={fType} onChange={(e) => setFType(e.target.value)} className={field} aria-label="Type"><option value="">Tous types</option>{types.map((t) => <option key={t} value={t}>{typeLabels[t] ?? t}</option>)}</select>
          <select value={fYear} onChange={(e) => setFYear(e.target.value)} className={field} aria-label="Exercice"><option value="">Tous exercices</option>{years.map((y) => <option key={y}>{y}</option>)}</select>
          <select value={fCo} onChange={(e) => setFCo(e.target.value)} className={field} aria-label="Entreprise"><option value="">Toutes entreprises</option>{companies.map((c) => <option key={c.id} value={c.id}>{c.ticker}</option>)}</select>
          <select value={fFolder} onChange={(e) => setFFolder(e.target.value)} className={field} aria-label="Dossier"><option value="">Tous dossiers</option>{folders.map((f) => <option key={f}>{f}</option>)}</select>
        </div>
      </div>

      {hits && (
        <section className="space-y-3">
          <div className="text-[13px] text-ink-2">{hits.length} document(s) correspondent à « {q} »</div>
          {hits.slice(0, 8).map((h) => (
            <div key={h.documentId} className="rounded-md border border-line bg-surface p-4">
              <Link href={`/research/documents/${h.documentId}?q=${encodeURIComponent(q)}`} className="text-[14px] font-medium hover:text-accent">{h.filename}</Link>
              <span className="text-[12px] text-ink-3 ml-2">{[h.issuer, h.fiscalYear, `${h.matches} passage(s)`].filter(Boolean).join(" · ")}</span>
              <ul className="mt-2 space-y-1.5">
                {h.passages.map((p) => (
                  <li key={p.chunkId} className="text-[13px] text-ink-2 leading-relaxed">
                    <Link href={`/research/documents/${h.documentId}?page=${p.page}&q=${encodeURIComponent(q)}`} className="text-[11.5px] font-mono text-accent mr-2">p. {p.page}</Link>
                    {/* snippet is HTML-escaped server-side; only <mark> tags are ours */}
                    <span dangerouslySetInnerHTML={{ __html: p.snippet }} />
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      )}

      {/* Selection bar */}
      {sel.length > 0 && (
        <div className="sticky top-16 z-20 flex flex-wrap items-center gap-2 rounded-md border border-line bg-surface shadow-[var(--shadow)] px-4 py-2.5">
          <span className="text-[13px] font-medium">{sel.length} sélectionné(s)</span>
          <button onClick={() => askAssistant(undefined, { documentIds: sel, label: `${sel.length} document(s) : ${selectedDocs.map((d) => d.filename).slice(0, 2).join(", ")}${sel.length > 2 ? "…" : ""}` })} className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-ink text-bg text-[12.5px]"><MessageSquareText size={13} /> Interroger la sélection</button>
          <button disabled={sel.length !== 2} onClick={() => router.push(`/research/compare?a=${sel[0]}&b=${sel[1]}`)} className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-line text-[12.5px] disabled:opacity-40" title="Sélectionnez exactement 2 documents"><GitCompare size={13} /> Comparer</button>
          <button onClick={remove} className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-line text-[12.5px] text-down ml-auto"><Trash2 size={13} /> Supprimer</button>
          <button onClick={() => setSel([])} className="text-[12px] text-ink-3">Désélectionner</button>
        </div>
      )}

      {/* List */}
      <section>
        <div className="flex items-baseline justify-between mb-2">
          <div className="text-[12.5px] text-ink-3">{docs.length} document(s) · {counts.ready} prêts{counts.pending ? ` · ${counts.pending} en traitement` : ""}{counts.issues ? ` · ${counts.issues} à vérifier` : ""}</div>
          {shown.length > 0 && <button onClick={() => setSel(sel.length === shown.length ? [] : shown.map((d) => d.id))} className="text-[12px] text-ink-3 hover:text-ink">{sel.length === shown.length ? "Tout désélectionner" : "Tout sélectionner"}</button>}
        </div>
        {!docs.length ? (
          <Empty title="Votre bibliothèque est vide">Importez vos premiers rapports annuels, présentations ou fichiers Excel. Ils seront classés, indexés et interrogeables en quelques secondes.</Empty>
        ) : (
          <div className="border border-line rounded-md overflow-hidden bg-surface divide-y divide-line">
            {shown.map((d) => {
              const I = icon(d.ext);
              return (
                <div key={d.id} className={`flex items-center gap-3 px-3 py-2.5 ${sel.includes(d.id) ? "bg-accent-soft/40" : "hover:bg-surface-2/50"}`}>
                  <input type="checkbox" checked={sel.includes(d.id)} onChange={() => toggle(d.id)} aria-label={`Sélectionner ${d.filename}`} className="accent-[var(--accent)]" />
                  <I size={18} className="text-ink-3 shrink-0" />
                  <Link href={`/research/documents/${d.id}`} className="min-w-0 flex-1">
                    <div className="text-[14px] truncate hover:text-accent">{d.filename}</div>
                    <div className="text-[12px] text-ink-3 truncate">
                      {[d.docType && (typeLabels[d.docType] ?? d.docType), d.issuer, d.periodLabel ?? d.fiscalYear, d.pageCount && `${d.pageCount} p.`, d.folder !== "Bibliothèque" && d.folder].filter(Boolean).join(" · ") || "—"}
                    </div>
                  </Link>
                  <div className="hidden md:flex gap-1 flex-wrap justify-end max-w-[260px]">{d.tags.slice(0, 3).map((t) => <Badge key={t}>{t}</Badge>)}</div>
                  <div className="w-[130px] text-right shrink-0">
                    {d.status === "ready" && <Badge tone="up">Prêt</Badge>}
                    {(d.status === "queued" || d.status === "processing") && <span className="inline-flex items-center gap-1 text-[12px] text-warn"><Loader2 size={12} className="animate-spin" />{d.stage ? STAGE[d.stage] : "En file"}</span>}
                    {d.status === "needs_ocr" && <Badge tone="warn" title="PDF scanné sans couche texte"><ScanText size={11} /> OCR requis</Badge>}
                    {d.status === "error" && <Badge tone="down" title={d.error ?? ""}>Erreur</Badge>}
                    {d.duplicateOf && <Badge>doublon</Badge>}
                  </div>
                  <div className="hidden lg:block w-[90px] text-right text-[11.5px] text-ink-3">{dateFr(d.createdAt)}</div>
                </div>
              );
            })}
            {!shown.length && <div className="px-4 py-6 text-[13px] text-ink-3 text-center">Aucun document ne correspond aux filtres.</div>}
          </div>
        )}
      </section>
    </div>
  );
}
