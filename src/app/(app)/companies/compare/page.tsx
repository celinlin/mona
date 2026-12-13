import { loadCompany, sectorRelevance } from "@/lib/server/fundamentals/service";
import { allGranularities, metricCatalog } from "@/lib/server/fundamentals/view";
import { PageHeader } from "@/components/ui";
import { CompareView, type CompareCompany } from "@/components/company/CompareView";

export const dynamic = "force-dynamic";
export const metadata = { title: "Comparer des entreprises", description: "Comparez les états financiers publiés de plusieurs entreprises cotées, avec les écarts de comparabilité signalés.", alternates: { canonical: "/companies/compare" } };

export default async function ComparePage({ searchParams }: { searchParams: Promise<{ t?: string }> }) {
  const tickers = [...new Set((await searchParams).t?.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean) ?? [])].slice(0, 15);
  const companies: CompareCompany[] = [];
  const errors: string[] = [];
  for (const t of tickers) {
    try {
      const c = await loadCompany(t);
      if (!c) { errors.push(`${t} : introuvable dans l'annuaire SEC`); continue; }
      companies.push({ ticker: c.ticker, name: c.name, currency: c.reporting_currency, fye: c.fiscal_year_end, taxonomy: c.taxonomy, sic: c.sic_description, notRelevant: sectorRelevance(c.sic).notRelevant, profile: sectorRelevance(c.sic).profile, series: (await allGranularities(c)).annual });
    } catch (e) {
      errors.push(`${t} : ${(e as Error).message}`);
    }
  }
  return (
    <div className="max-w-[1240px] mx-auto">
      <PageHeader title="Comparer des entreprises" sub="Exercices publiés, écarts de comparabilité signalés." />
      <CompareView companies={companies} catalog={metricCatalog()} errors={errors} />
    </div>
  );
}
