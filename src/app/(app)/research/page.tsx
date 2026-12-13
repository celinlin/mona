import Link from "next/link";
import { requireUser } from "@/lib/server/auth";
import { asUser, q } from "@/lib/server/db";
import { listDocuments } from "@/lib/server/documents/store";
import { searchLibrary } from "@/lib/server/documents/search";
import { DOC_TYPE_LABELS } from "@/lib/server/documents/analyze";
import { storageKind } from "@/lib/server/storage";
import { PageHeader } from "@/components/ui";
import { Library } from "@/components/documents/Library";
import { JournalPanel, type JournalEntry } from "@/components/journal/JournalPanel";
import { ago } from "@/lib/format";

export const metadata = { title: "Mes recherches", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const TABS = [
  ["documents", "Documents"],
  ["journal", "Journal de recherche"],
  ["analyses", "Analyses enregistrées"],
] as const;

export default async function Research({ searchParams }: { searchParams: Promise<{ q?: string; tab?: string }> }) {
  const user = await requireUser();
  const { q: query, tab = "documents" } = await searchParams;
  return (
    <div className="max-w-[1240px] mx-auto">
      <PageHeader title="Mes recherches" sub="Vos documents (rapports annuels, présentations…) et vos notes, visibles par vous seule." />
      <div className="flex gap-1 rule-b mb-8 overflow-x-auto scroll-thin" role="tablist">
        {TABS.map(([id, label]) => (
          <Link key={id} href={`/research?tab=${id}`} role="tab" aria-selected={tab === id} className={`shrink-0 h-10 px-3 text-[13.5px] border-b-2 -mb-px flex items-center ${tab === id ? "border-ink text-ink font-medium" : "border-transparent text-ink-2 hover:text-ink"}`}>
            {label}
          </Link>
        ))}
      </div>
      {tab === "journal" ? <JournalTab userId={user.id} /> : tab === "analyses" ? <AnalysesTab userId={user.id} /> : <DocumentsTab userId={user.id} query={query} />}
    </div>
  );
}

async function DocumentsTab({ userId, query }: { userId: string; query?: string }) {
  const docs = await listDocuments(userId, { limit: 2000 });
  const hits = query?.trim() ? await searchLibrary(userId, query, { limit: 30 }) : null;
  const ids = [...new Set(docs.map((d) => d.companyId).filter((x): x is number => x != null))];
  const companies = ids.length ? await q<{ id: number; ticker: string; name: string }>(`select id, ticker, name from companies where id = any($1::int[]) order by ticker`, [ids]) : [];
  return (
    <>
      <Library docs={docs} hits={hits} q={query ?? ""} typeLabels={DOC_TYPE_LABELS} companies={companies} directUpload={storageKind() === "supabase"} />
      <p className="mt-8 text-[12px] text-ink-3 max-w-3xl leading-relaxed">
        Stockage : {storageKind() === "supabase" ? "bucket privé Supabase, accessible uniquement par votre compte" : "disque local de cette instance"}. Les documents ne sont transmis à un service d&apos;IA externe que si vous l&apos;autorisez dans Paramètres → Confidentialité. Pour analyser des tableaux sans aucun envoi au serveur, utilisez <Link href="/analytics" className="underline">Analyse de fichiers</Link> (traitement 100 % dans le navigateur).
      </p>
    </>
  );
}

async function JournalTab({ userId }: { userId: string }) {
  const entries = await asUser(userId, (t) =>
    t.query<JournalEntry>("select j.*, c.ticker from journal_entries j left join companies c on c.id = j.company_id where j.user_id = $1 order by j.created_at desc limit 500", [userId]),
  );
  return <JournalPanel companyId={null} entries={entries} showCompany />;
}

async function AnalysesTab({ userId }: { userId: string }) {
  const rows = await asUser(userId, (t) =>
    t.query<{ id: number; question: string; mode: string; created_at: string; scope: { ticker?: string; documentIds?: number[] } }>(
      "select id, question, mode, created_at, scope from ai_answers where user_id = $1 order by created_at desc limit 100",
      [userId],
    ),
  );
  if (!rows.length) return <p className="text-[14px] text-ink-3">Aucune analyse enregistrée. Les questions posées à l&apos;assistant lorsque vous êtes connecté apparaissent ici.</p>;
  return (
    <ul>
      {rows.map((r) => (
        <li key={r.id} className="py-3 rule-b flex flex-col md:flex-row md:items-baseline gap-1 md:gap-4">
          <span className="flex-1 text-[14px]">{r.question}</span>
          <span className="text-[12px] text-ink-3 shrink-0">
            {r.scope?.ticker ? `${r.scope.ticker} · ` : ""}
            {r.scope?.documentIds?.length ? `${r.scope.documentIds.length} document(s) · ` : ""}
            {r.mode === "llm" ? "synthèse IA" : "recherche déterministe"} · {ago(r.created_at)}
          </span>
        </li>
      ))}
    </ul>
  );
}
