import { notFound } from "next/navigation";
import { currentUser } from "@/lib/server/auth";
import { asUser } from "@/lib/server/db";
import { loadCompany, filingsFor, fundamentals, sectorRelevance } from "@/lib/server/fundamentals/service";
import { allGranularities, metricCatalog, valuation, verificationReport } from "@/lib/server/fundamentals/view";
import { describeFiling } from "@/lib/server/alerts";
import { CompanyWorkspace } from "@/components/company/CompanyWorkspace";
import { AssistantScopeSetter } from "@/components/Shell";
import { Empty } from "@/components/ui";
import type { JournalEntry } from "@/components/journal/JournalPanel";

export const dynamic = "force-dynamic";
// first visit of a European issuer downloads its annual reports (a few MB each) from the ESEF registry
export const maxDuration = 120;

export async function generateMetadata({ params }: { params: Promise<{ ticker: string }> }) {
  const t = decodeURIComponent((await params).ticker).toUpperCase();
  return {
    title: `${t} : états financiers et rapports publiés`,
    description: `Chiffre d'affaires, marges, dette, flux de trésorerie et rapports réglementaires de ${t}, issus des données publiées par la société (SEC ou rapport annuel européen ESEF), avec la source de chaque chiffre.`,
    alternates: { canonical: `/companies/${encodeURIComponent(t)}` },
  };
}

type Doc = { id: number; filename: string; doc_type: string | null; fiscal_year: number | null; status: string; page_count: number | null; created_at: string };

export default async function CompanyPage({ params }: { params: Promise<{ ticker: string }> }) {
  const user = await currentUser();
  const ticker = decodeURIComponent((await params).ticker).toUpperCase();
  if (!/^[A-Z0-9.\-]{1,20}$/.test(ticker)) notFound();
  let company;
  try {
    company = await loadCompany(ticker);
  } catch (e) {
    return (
      <Empty title="Source indisponible">
        La source officielle (SEC EDGAR ou registre européen ESEF) n&apos;a pas répondu pour {ticker} ({(e as Error).message}). Les données déjà stockées restent consultables ; réessayez dans un instant.
      </Empty>
    );
  }
  if (!company) notFound();
  const [f, series, val, rawFilings, checks] = await Promise.all([fundamentals(company), allGranularities(company), valuation(company), filingsFor(company.id, 80), verificationReport(company)]);
  const filings = rawFilings.map((x) => ({ ...x, label: describeFiling(x.form, x.items) }));
  const priv = user
    ? await asUser(user.id, async (tx) => {
        const [watch] = await tx.query<{ thesis_group: string; note: string | null }>("select thesis_group, note from watchlist_items where user_id = $1 and company_id = $2", [user.id, company.id]);
        const docs = await tx.query<Doc>("select id, filename, doc_type, fiscal_year, status, page_count, created_at from documents where user_id = $1 and company_id = $2 order by fiscal_year desc nulls last, created_at desc", [user.id, company.id]);
        const journal = await tx.query<JournalEntry>("select id, kind, title, body, status, review_at, created_at, updated_at from journal_entries where user_id = $1 and company_id = $2 order by created_at desc", [user.id, company.id]);
        return { watch: watch ?? null, docs, journal };
      })
    : { watch: null, docs: [] as Doc[], journal: [] as JournalEntry[] };
  return (
    <>
      <AssistantScopeSetter scope={{ ticker: company.ticker, companyName: company.name }} />
      <CompanyWorkspace
        company={company}
        series={series}
        catalog={metricCatalog()}
        coverage={f.coverage}
        valuation={val}
        filings={filings}
        watch={priv.watch}
        documents={priv.docs}
        journal={priv.journal}
        relevance={sectorRelevance(company.sic)}
        checks={checks}
      />
    </>
  );
}
