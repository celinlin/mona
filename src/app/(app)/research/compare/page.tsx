import Link from "next/link";
import { requireUser } from "@/lib/server/auth";
import { diffStoredDocuments, getDocument } from "@/lib/server/documents/store";
import { PageHeader, Section, Empty, Badge } from "@/components/ui";
import { AskButton } from "@/components/AskButton";

export const metadata = { title: "Comparaison de documents" };

export default async function Compare({ searchParams }: { searchParams: Promise<{ a?: string; b?: string }> }) {
  const user = await requireUser();
  const sp = await searchParams;
  const [a, b] = await Promise.all([getDocument(user.id, Number(sp.a) || 0), getDocument(user.id, Number(sp.b) || 0)]);
  if (!a || !b) return <Empty title="Sélectionnez deux documents">Depuis la bibliothèque, cochez deux publications puis « Comparer ».</Empty>;
  // older document on the left
  const [A, B] = (a.fiscalYear ?? 0) <= (b.fiscalYear ?? 0) ? [a, b] : [b, a];
  const d = await diffStoredDocuments(user.id, A.id, B.id);
  if (!d) return <Empty title="Comparaison impossible" />;
  const ref = (doc: typeof A, page: number, text?: string) => `/research/documents/${doc.id}?page=${page}${text ? `&hl=${encodeURIComponent(text.slice(0, 120))}` : ""}`;
  const head = (doc: typeof A) => (
    <Link href={`/research/documents/${doc.id}`} className="block rounded-md border border-line bg-surface p-4 hover:border-line-strong">
      <div className="text-[14px] font-medium truncate">{doc.filename}</div>
      <div className="text-[12px] text-ink-3">{[doc.issuer, doc.periodLabel ?? doc.fiscalYear, doc.pageCount && `${doc.pageCount} p.`].filter(Boolean).join(" · ")}</div>
    </Link>
  );
  return (
    <div className="max-w-[1240px] mx-auto">
      <PageHeader title="Ce qui a changé" sub="Comparaison déterministe : chiffres extraits, risques apparus ou disparus, guidance et formulations modifiées. Chaque élément renvoie à sa page dans chaque document." right={<AskButton label="Analyser les différences" q="Quelles sont les principales différences entre ces publications et que signifient-elles ?" scope={{ documentIds: [A.id, B.id], label: "2 documents comparés" }} />} />
      <div className="grid md:grid-cols-2 gap-4 mb-10">{head(A)}{head(B)}</div>

      <Section title="Chiffres modifiés" className="mb-10">
        {d.figures.length ? (
          <div className="overflow-x-auto scroll-thin border border-line rounded-md bg-surface">
            <table className="w-full text-[13px] num">
              <thead><tr className="border-b border-line text-ink-2"><th className="text-left px-3 py-2 font-medium">Indicateur</th><th className="text-right px-3 py-2 font-medium">Avant</th><th className="text-right px-3 py-2 font-medium">Après</th><th className="text-right px-3 py-2 font-medium">Variation</th><th className="text-left px-3 py-2 font-medium">Remarque</th></tr></thead>
              <tbody>
                {d.figures.map((f, i) => (
                  <tr key={i} className="border-b border-line last:border-0">
                    <td className="px-3 py-2">{f.label}</td>
                    <td className="px-3 py-2 text-right">{f.old ? <Link href={ref(A, f.old.page, f.old.rawText)} className="hover:text-accent">{f.old.value.toLocaleString("fr-FR")} <span className="text-[11px] text-ink-3">p. {f.old.page}</span></Link> : "—"}</td>
                    <td className="px-3 py-2 text-right">{f.new ? <Link href={ref(B, f.new.page, f.new.rawText)} className="hover:text-accent">{f.new.value.toLocaleString("fr-FR")} <span className="text-[11px] text-ink-3">p. {f.new.page}</span></Link> : "—"}</td>
                    <td className={`px-3 py-2 text-right ${f.changePct == null ? "text-ink-3" : f.changePct >= 0 ? "text-up" : "text-down"}`}>{f.changePct == null ? "n. c." : `${f.changePct >= 0 ? "+" : ""}${f.changePct.toFixed(1).replace(".", ",")} %`}</td>
                    <td className="px-3 py-2 text-[12px] text-ink-3">{f.note ?? (f.comparable ? "" : "non comparable")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="text-[13px] text-ink-3">Aucun indicateur commun extrait des deux documents.</p>}
      </Section>

      <div className="grid lg:grid-cols-2 gap-10 mb-10">
        <Section title={`Nouveaux risques (${d.newRisks.length})`}>
          <ul className="space-y-3">{d.newRisks.slice(0, 20).map((r, i) => <li key={i} className="text-[13px] leading-relaxed"><Badge tone="warn">{r.category}</Badge> <Link href={ref(B, r.page, r.text)} className="font-mono text-[11px] text-accent mx-1">p. {r.page}</Link>{r.text.slice(0, 300)}</li>)}</ul>
          {!d.newRisks.length && <p className="text-[13px] text-ink-3">Aucun.</p>}
        </Section>
        <Section title={`Risques disparus (${d.removedRisks.length})`}>
          <ul className="space-y-3">{d.removedRisks.slice(0, 20).map((r, i) => <li key={i} className="text-[13px] leading-relaxed text-ink-2"><Badge>{r.category}</Badge> <Link href={ref(A, r.page, r.text)} className="font-mono text-[11px] text-accent mx-1">p. {r.page}</Link>{r.text.slice(0, 300)}</li>)}</ul>
          {!d.removedRisks.length && <p className="text-[13px] text-ink-3">Aucun.</p>}
        </Section>
      </div>

      <Section title="Guidance & perspectives" className="mb-10">
        <div className="space-y-3">
          {d.guidance.map((g, i) => (
            <div key={i} className="grid md:grid-cols-2 gap-3 rounded-md border border-line bg-surface p-3">
              <div className="text-[13px] text-ink-2">{g.a ? <><Link href={ref(A, g.a.page, g.a.text)} className="font-mono text-[11px] text-accent mr-1.5">p. {g.a.page}</Link>{g.a.text.slice(0, 320)}</> : <span className="text-ink-3">— (absent)</span>}</div>
              <div className="text-[13px]">{g.b ? <><Link href={ref(B, g.b.page, g.b.text)} className="font-mono text-[11px] text-accent mr-1.5">p. {g.b.page}</Link>{g.b.text.slice(0, 320)}</> : <span className="text-ink-3">— (retiré)</span>}<div className="mt-1"><Badge tone={g.kind === "added" ? "up" : g.kind === "removed" ? "down" : "warn"}>{g.kind === "added" ? "nouveau" : g.kind === "removed" ? "retiré" : "modifié"}</Badge></div></div>
            </div>
          ))}
          {!d.guidance.length && <p className="text-[13px] text-ink-3">Aucune phrase de guidance détectée.</p>}
        </div>
      </Section>

      <Section title={`Formulations significativement modifiées (${d.modifiedPassages.length})`}>
        <div className="space-y-3">
          {d.modifiedPassages.slice(0, 25).map((m, i) => (
            <div key={i} className="grid md:grid-cols-2 gap-3 rounded-md border border-line bg-surface p-3 text-[13px] leading-relaxed">
              <div className="text-ink-2"><Link href={ref(A, m.a.page, m.a.text)} className="font-mono text-[11px] text-accent mr-1.5">p. {m.a.page}</Link>{m.a.text.slice(0, 420)}</div>
              <div><Link href={ref(B, m.b.page, m.b.text)} className="font-mono text-[11px] text-accent mr-1.5">p. {m.b.page}</Link>{m.b.text.slice(0, 420)}<div className="text-[11px] text-ink-3 mt-1">similarité {Math.round(m.similarity * 100)} %</div></div>
            </div>
          ))}
          {!d.modifiedPassages.length && <p className="text-[13px] text-ink-3">Aucune.</p>}
        </div>
      </Section>
    </div>
  );
}
