import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft, ChevronRight, Download, AlertTriangle, GitCompare, ExternalLink } from "lucide-react";
import { requireUser } from "@/lib/server/auth";
import { getDocument, getPage, getSuspiciousPassages } from "@/lib/server/documents/store";
import { DOC_TYPE_LABELS, METRIC_LABELS } from "@/lib/server/documents/analyze";
import { searchChunks } from "@/lib/server/documents/search";
import { one } from "@/lib/server/db";
import { Badge, Section } from "@/components/ui";
import { AskButton } from "@/components/AskButton";
import { AssistantScopeSetter } from "@/components/Shell";
import { DocumentActions } from "@/components/documents/DocumentActions";

export const metadata = { title: "Document", robots: { index: false, follow: false } };
import { dateFr } from "@/lib/format";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
function highlight(text: string, q: string | undefined, passages: string[]) {
  let html = esc(text);
  const terms = (q ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 3).slice(0, 8);
  for (const t of terms) html = html.replace(new RegExp(`(${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "giu"), "<mark>$1</mark>");
  for (const p of passages) {
    const e = esc(p.trim()).slice(0, 160);
    if (e.length > 30 && html.includes(e)) html = html.replace(e, `<span class="bg-warn-soft rounded-sm">${e}</span>`);
  }
  return html;
}

export default async function DocumentView({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ page?: string; q?: string; hl?: string }> }) {
  const user = await requireUser();
  const id = Number((await params).id);
  const sp = await searchParams;
  if (!Number.isInteger(id) || id <= 0) notFound();
  const doc = await getDocument(user.id, id);
  if (!doc) notFound();
  let pageNo = Number(sp.page ?? 0);
  if (!pageNo && sp.q) pageNo = (await searchChunks(user.id, sp.q, { documentIds: [id], limit: 1 }))[0]?.page ?? 1;
  pageNo = pageNo || 1;
  const page = await getPage(user.id, id, pageNo);
  const suspicious = await getSuspiciousPassages(user.id, id);
  const company = doc.companyId ? await one<{ ticker: string; name: string }>("select ticker, name from companies where id = $1", [doc.companyId]) : undefined;
  const prev = doc.previousVersionId ? (await getDocument(user.id, doc.previousVersionId).then((d) => (d ? { id: d.id, filename: d.filename, fiscal_year: d.fiscalYear } : undefined))) : undefined;
  const s = doc.summary;
  const pageCount = page?.pageCount ?? doc.pageCount ?? 1;
  const hl = sp.hl ? [sp.hl] : [];
  const pageLink = (p: number, extra = "") => `/research/documents/${id}?page=${p}${sp.q ? `&q=${encodeURIComponent(sp.q)}` : ""}${extra}`;
  const risksByCat = new Map<string, typeof doc.risks>();
  for (const r of doc.risks) (risksByCat.get(r.category) ?? risksByCat.set(r.category, []).get(r.category)!).push(r);

  return (
    <div className="max-w-[1320px] mx-auto">
      <AssistantScopeSetter scope={{ documentIds: [id], ticker: company?.ticker, label: doc.filename }} />
      <div className="mb-6">
        <Link href="/research" className="text-[12.5px] text-ink-3 hover:text-ink">← Bibliothèque</Link>
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 mt-2">
          <div className="min-w-0">
            <div className="eyebrow flex flex-wrap gap-2">
              {doc.docType && <span>{DOC_TYPE_LABELS[doc.docType]}</span>}
              {doc.periodLabel && <span>· {doc.periodLabel}</span>}
              {company && <Link href={`/companies/${company.ticker}`} className="hover:underline">· {company.ticker}</Link>}
            </div>
            <h1 className="display text-[28px] md:text-[34px] leading-tight mt-1 break-words">{doc.filename}</h1>
            <div className="text-[12.5px] text-ink-3 mt-1">
              {[doc.issuer, doc.pageCount && `${doc.pageCount} pages`, doc.units && `unités : ${doc.units}`, doc.currency, doc.language?.toUpperCase(), `importé le ${dateFr(doc.createdAt)}`].filter(Boolean).join(" · ")}
              {doc.sourceUrl && <> · <a href={doc.sourceUrl} target="_blank" rel="noreferrer" className="hover:underline inline-flex items-center gap-0.5">source <ExternalLink size={10} /></a></>}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <AskButton label="Interroger ce document" scope={{ documentIds: [id], ticker: company?.ticker, label: doc.filename }} />
            {prev && <Link href={`/research/compare?a=${prev.id}&b=${id}`} className="inline-flex items-center gap-1.5 h-9 px-3 rounded-md border border-line bg-surface text-[13px]"><GitCompare size={14} /> Comparer avec {prev.fiscal_year}</Link>}
            <a href={`/api/documents/${id}/file`} className="inline-flex items-center gap-1.5 h-9 px-3 rounded-md border border-line bg-surface text-[13px]"><Download size={14} /> Original</a>
            <DocumentActions id={id} status={doc.status} />
          </div>
        </div>
      </div>

      {(doc.warnings.length > 0 || suspicious.length > 0 || doc.status !== "ready") && (
        <div className="space-y-2 mb-6">
          {doc.status === "error" && <div className="flex gap-2 text-[13px] rounded-md bg-down-soft text-down px-3 py-2"><AlertTriangle size={14} className="mt-0.5" />Erreur de traitement : {doc.error}</div>}
          {doc.status !== "ready" && doc.status !== "error" && <div className="text-[13px] rounded-md bg-warn-soft text-warn px-3 py-2">Statut : {doc.status}{doc.stage ? ` (${doc.stage})` : ""}</div>}
          {doc.warnings.map((w, i) => <div key={i} className="flex gap-2 text-[13px] rounded-md bg-warn-soft text-warn px-3 py-2"><AlertTriangle size={14} className="mt-0.5 shrink-0" />{w}</div>)}
          {suspicious.length > 0 && <div className="text-[12.5px] text-ink-2">Passages signalés (instructions potentielles envoyées à une IA, ignorées par l’assistant) : {suspicious.slice(0, 5).map((p, i) => <Link key={i} href={pageLink(p.page ?? 1)} className="text-accent mx-1">p. {p.page}</Link>)}</div>}
        </div>
      )}

      <div className="grid lg:grid-cols-[minmax(0,1fr)_400px] gap-8">
        {/* Reader */}
        <div className="min-w-0">
          <div className="flex items-center justify-between gap-3 mb-3">
            <div className="text-[13px] font-medium">{page?.label ?? `Page ${pageNo}`} <span className="text-ink-3 font-normal">/ {pageCount}</span></div>
            <div className="flex items-center gap-1">
              <Link aria-label="Page précédente" href={pageLink(Math.max(1, pageNo - 1))} className={`p-1.5 rounded-md border border-line ${pageNo <= 1 ? "pointer-events-none opacity-40" : "hover:bg-surface-2"}`}><ChevronLeft size={16} /></Link>
              <form action={`/research/documents/${id}`} className="flex items-center">
                {sp.q && <input type="hidden" name="q" value={sp.q} />}
                <input name="page" defaultValue={pageNo} className="w-14 h-8 text-center rounded-md border border-line bg-surface text-[13px] num" aria-label="Aller à la page" />
              </form>
              <Link aria-label="Page suivante" href={pageLink(Math.min(pageCount, pageNo + 1))} className={`p-1.5 rounded-md border border-line ${pageNo >= pageCount ? "pointer-events-none opacity-40" : "hover:bg-surface-2"}`}><ChevronRight size={16} /></Link>
            </div>
          </div>
          <article className="rounded-md border border-line bg-surface px-6 md:px-10 py-8 min-h-[60vh]">
            {page ? (
              <>
                <div className="text-[14px] leading-[1.75] whitespace-pre-wrap break-words font-serif" dangerouslySetInnerHTML={{ __html: highlight(page.text, sp.q, hl) }} />
                {page.tables.map((t, i) => (
                  <div key={i} className="mt-6 overflow-x-auto scroll-thin border border-line rounded-md">
                    {t.name && <div className="px-3 py-1.5 text-[12px] font-medium bg-surface-2">{t.name}</div>}
                    <table className="text-[12px] num w-full">
                      <tbody>{t.rows.slice(0, 300).map((r, j) => <tr key={j} className="border-t border-line">{r.slice(0, 30).map((c, k) => <td key={k} className={`px-2 py-1 whitespace-nowrap ${k ? "text-right" : "sticky left-0 bg-surface"}`}>{c}</td>)}</tr>)}</tbody>
                    </table>
                    {t.rows.length > 300 && <div className="px-3 py-1 text-[11px] text-ink-3">{t.rows.length - 300} lignes supplémentaires non affichées</div>}
                  </div>
                ))}
              </>
            ) : <p className="text-ink-3 text-[14px]">{doc.status === "ready" ? "Page introuvable." : "Le texte sera disponible à la fin de l’analyse."}</p>}
          </article>
          <p className="text-[11.5px] text-ink-3 mt-2">Texte extrait de l’original (mise en page simplifiée). Les passages cités par l’assistant sont surlignés. Téléchargez l’original pour la mise en forme exacte.</p>
        </div>

        {/* Analysis panel */}
        <aside className="space-y-8">
          {s && (
            <Section title="Synthèse extractive" aside={`méthode : ${s.method === "extractive" ? "extraction déterministe" : s.method}`}>
              <p className="text-[13.5px] leading-relaxed">{s.overview}</p>
              {s.highlights.length > 0 && (
                <ul className="mt-3 space-y-2">
                  {s.highlights.slice(0, 6).map((h, i) => <li key={i} className="text-[13px] text-ink-2 leading-relaxed"><Link href={pageLink(h.page, `&hl=${encodeURIComponent(h.text.slice(0, 120))}`)} className="font-mono text-[11px] text-accent mr-1.5">p. {h.page}</Link>{h.text.slice(0, 260)}</li>)}
                </ul>
              )}
            </Section>
          )}
          <Section title="Chiffres clés extraits" aside={`${doc.metrics.length} valeur(s)`}>
            {doc.metrics.length ? (
              <div className="divide-y divide-line">
                {doc.metrics.map((m, i) => (
                  <Link key={i} href={pageLink(m.page, `&hl=${encodeURIComponent(m.rawText.slice(0, 120))}`)} className="flex items-start justify-between gap-3 py-2 hover:underline" title={m.rawText}>
                    <div className="min-w-0">
                      <div className="text-[13px]">{METRIC_LABELS[m.metric] ?? m.label}</div>
                      <div className="text-[11px] text-ink-3 truncate">« {m.label} » · p. {m.page}{m.period ? ` · ${m.period}` : ""}</div>
                      {m.uncertain && <div className="text-[11px] text-warn">{m.notes?.join(" ; ") || "incertain"}</div>}
                    </div>
                    <div className="text-right shrink-0">
                      <div className="num text-[13.5px]">{m.value.toLocaleString("fr-FR")}{m.unit === "percent" ? " %" : ""}</div>
                      <div className="text-[11px] text-ink-3">{[m.scale && m.scale !== "units" ? { thousands: "milliers", millions: "millions", billions: "milliards" }[m.scale] : null, m.currency].filter(Boolean).join(" ")}</div>
                    </div>
                  </Link>
                ))}
              </div>
            ) : <p className="text-[13px] text-ink-3">Aucun indicateur reconnu avec certitude.</p>}
          </Section>
          {s && s.guidance.length > 0 && (
            <Section title="Prévisions de la direction">
              <ul className="space-y-2">{s.guidance.slice(0, 6).map((g, i) => <li key={i} className="text-[13px] text-ink-2 leading-relaxed"><Link href={pageLink(g.page, `&hl=${encodeURIComponent(g.text.slice(0, 120))}`)} className="font-mono text-[11px] text-accent mr-1.5">p. {g.page}</Link>{g.text.slice(0, 280)}</li>)}</ul>
            </Section>
          )}
          <Section title="Risques mentionnés" aside={`${doc.risks.length} passage(s)`}>
            {[...risksByCat.entries()].map(([cat, rs]) => (
              <details key={cat} className="py-1.5 border-b border-line last:border-0">
                <summary className="text-[13px] cursor-pointer flex justify-between"><span className="capitalize">{cat}</span><span className="text-ink-3">{rs.length}</span></summary>
                <ul className="mt-2 space-y-2">{rs.slice(0, 8).map((r, i) => <li key={i} className="text-[12.5px] text-ink-2 leading-relaxed"><Link href={pageLink(r.page, `&hl=${encodeURIComponent(r.text.slice(0, 120))}`)} className="font-mono text-[11px] text-accent mr-1.5">p. {r.page}</Link>{r.text.slice(0, 260)}</li>)}</ul>
              </details>
            ))}
            {!doc.risks.length && <p className="text-[13px] text-ink-3">Aucun passage de risque détecté.</p>}
          </Section>
          {s?.detection && (
            <Section title="Pourquoi ces détections">
              <dl className="text-[12.5px] space-y-1.5">
                {s.detection.classification && <div><dt className="text-ink-3 inline">Type : </dt><dd className="inline">{DOC_TYPE_LABELS[s.detection.classification.docType]} ({Math.round(s.detection.classification.confidence * 100)} %) — {s.detection.classification.evidence.slice(0, 2).join(" ; ")}</dd></div>}
                {s.detection.issuer && <div><dt className="text-ink-3 inline">Émetteur : </dt><dd className="inline">{s.detection.issuer.issuer} ({Math.round(s.detection.issuer.confidence * 100)} %)</dd></div>}
                {s.detection.units?.evidence && <div><dt className="text-ink-3 inline">Unités : </dt><dd className="inline">« {s.detection.units.evidence.text.slice(0, 80)} » p. {s.detection.units.evidence.page}</dd></div>}
              </dl>
            </Section>
          )}
          {doc.tags.length > 0 && <div className="flex flex-wrap gap-1.5">{doc.tags.map((t) => <Badge key={t}>{t}</Badge>)}</div>}
        </aside>
      </div>
    </div>
  );
}
