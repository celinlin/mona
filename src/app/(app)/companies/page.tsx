import Link from "next/link";
import { q } from "@/lib/server/db";
import { PageHeader, Section } from "@/components/ui";
import { CompanySearch } from "@/components/company/CompanySearch";
import { ago } from "@/lib/format";

export const dynamic = "force-dynamic";
export const metadata = { title: "Entreprises cotées : états financiers SEC", description: "Recherchez parmi environ 10 000 sociétés cotées aux États-Unis : chiffre d'affaires, marges, dette et flux de trésorerie issus des dépôts SEC.", alternates: { canonical: "/companies" } };

const FEATURED = [
  { group: "Technologie US", tickers: ["MSFT", "GOOGL", "AMZN", "AAPL", "NVDA", "META"] },
  { group: "Europe (20-F / 40-F)", tickers: ["ASML", "SAP", "NVO", "TTE", "SNY", "AZN"] },
  { group: "Finance", tickers: ["JPM", "V", "MA", "BRK-B"] },
];

export default async function Companies() {
  const recent = await q<{ ticker: string; name: string; sic_description: string | null; facts_retrieved_at: string | null }>(
    "select ticker, name, sic_description, facts_retrieved_at from companies where facts_retrieved_at is not null order by facts_retrieved_at desc limit 18",
  );
  return (
    <div className="max-w-[1100px] mx-auto">
      <PageHeader
        title="Entreprises"
        sub="Les comptes publiés par environ 10 000 sociétés cotées aux États-Unis, y compris des sociétés étrangères. Source : la SEC, le régulateur de la Bourse américaine."
        right={<Link href="/companies/compare?t=MSFT,GOOGL,AMZN" className="inline-flex items-center h-9 px-3 rounded-md border border-line text-[13px] hover:border-line-strong">Comparer des sociétés</Link>}
      />
      <CompanySearch />
      <div className="grid md:grid-cols-3 gap-8 mt-12">
        {FEATURED.map((f) => (
          <Section key={f.group} title={f.group}>
            <div className="flex flex-wrap gap-1.5">
              {f.tickers.map((t) => (
                <Link key={t} href={`/companies/${t}`} className="h-8 px-3 rounded-md border border-line font-mono text-[12.5px] flex items-center hover:border-ink">{t}</Link>
              ))}
            </div>
          </Section>
        ))}
      </div>
      {recent.length > 0 && (
        <Section title="Données récemment actualisées" className="mt-12">
          <div className="rule-t">
            {recent.map((c) => (
              <Link key={c.ticker} href={`/companies/${c.ticker}`} className="flex items-center gap-4 px-2 py-2.5 rule-b hover:bg-surface-2/60">
                <span className="font-mono text-[12.5px] w-16">{c.ticker}</span>
                <span className="flex-1 truncate text-[14px]">{c.name}</span>
                <span className="hidden md:block text-[12px] text-ink-3 truncate max-w-[260px]">{c.sic_description}</span>
                <span className="text-[11.5px] text-ink-3 w-24 text-right">{ago(c.facts_retrieved_at)}</span>
              </Link>
            ))}
          </div>
        </Section>
      )}
    </div>
  );
}
