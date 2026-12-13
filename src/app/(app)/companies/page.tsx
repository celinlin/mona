import Link from "next/link";
import { q } from "@/lib/server/db";
import { PageHeader, Section } from "@/components/ui";
import { CompanySearch } from "@/components/company/CompanySearch";
import { ago } from "@/lib/format";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "Entreprises cotées : États-Unis et Europe",
  description: "Recherchez parmi les sociétés cotées aux États-Unis (dépôts SEC) et en Europe (rapports annuels ESEF) : chiffre d'affaires, marges, dette et flux de trésorerie, avec la source de chaque chiffre.",
  alternates: { canonical: "/companies" },
};

const FEATURED = [
  { group: "Technologie US", tickers: ["MSFT", "GOOGL", "AMZN", "AAPL", "NVDA", "META"] },
  { group: "Européennes cotées aussi aux États-Unis", tickers: ["ASML", "SAP", "NVO", "TTE", "SNY", "AZN"] },
  { group: "Finance", tickers: ["JPM", "V", "MA", "BRK-B"] },
];

/** European issuers shown as examples (identified by LEI; the link uses the listing symbol once it is known). */
const EU_FEATURED: { lei: string; label: string }[] = [
  { lei: "IOG4E947OATN0KJYSD45", label: "LVMH" },
  { lei: "529900S21EQ1BO4ESM68", label: "TotalEnergies" },
  { lei: "529900JI1GG6F7RKVI53", label: "L’Oréal" },
  { lei: "MINO79WLOO247M1IL051", label: "Airbus" },
  { lei: "969500A1YF1XUYYXS284", label: "Schneider Electric" },
  { lei: "5QK37QC7NWOJ8D7WVQ45", label: "Iberdrola" },
  { lei: "549300TTCXZOGZM2EY83", label: "Inditex" },
  { lei: "WOCMU6HCI0OJWNPRZS33", label: "Enel" },
  { lei: "549300RIVY5EX8RCON76", label: "Ferrari" },
  { lei: "724500K5PTPSST86UQ23", label: "Heineken" },
  { lei: "549300A0JPRWG1KI7U06", label: "Nokia" },
];

export default async function Companies() {
  const euRows = await q<{ lei: string; ticker: string | null }>("select lei, ticker from eu_issuers where lei = any($1)", [EU_FEATURED.map((e) => e.lei)]).catch(() => []);
  const euTicker = new Map(euRows.map((r) => [r.lei, r.ticker]));
  const euCount = await q<{ n: number }>("select count(*)::int n from eu_issuers").then((r) => r[0]?.n ?? 0).catch(() => 0);
  const recent = await q<{ ticker: string; name: string; sic_description: string | null; facts_retrieved_at: string | null }>(
    "select ticker, name, sic_description, facts_retrieved_at from companies where facts_retrieved_at is not null order by facts_retrieved_at desc limit 18",
  );
  return (
    <div className="max-w-[1100px] mx-auto">
      <PageHeader
        title="Entreprises"
        sub={`Les comptes publiés par environ 10 000 sociétés cotées aux États-Unis (source : la SEC, le régulateur américain)${euCount ? ` et par ${euCount.toLocaleString("fr-FR")} sociétés cotées en Europe (source : leurs rapports annuels officiels au format européen ESEF)` : ""}.`}
        right={<Link href="/companies/compare?t=MSFT,GOOGL,AMZN" className="inline-flex items-center h-9 px-3 rounded-md border border-line text-[13px] hover:border-line-strong">Comparer des sociétés</Link>}
      />
      <CompanySearch />
      <div className="grid md:grid-cols-2 lg:grid-cols-4 gap-8 mt-12">
        <Section title="Europe (rapports ESEF)">
          <div className="flex flex-wrap gap-1.5">
            {EU_FEATURED.map((e) => (
              <Link key={e.lei} href={`/companies/${encodeURIComponent(euTicker.get(e.lei) ?? e.lei)}`} className="h-8 px-3 rounded-md border border-line text-[12.5px] flex items-center hover:border-ink">{e.label}</Link>
            ))}
          </div>
        </Section>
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
      <details className="mt-10 text-[13px] text-ink-2 max-w-[760px]">
        <summary className="cursor-pointer text-ink">Quelles sociétés européennes sont couvertes ?</summary>
        <div className="mt-2 space-y-2 leading-relaxed">
          <p>Depuis 2021, les sociétés cotées sur un marché réglementé de l’Union européenne doivent publier leur rapport annuel dans un format lisible par ordinateur (ESEF). mona. lit ces rapports depuis le registre public de XBRL International (filings.xbrl.org) : chaque chiffre renvoie au rapport d’origine.</p>
          <p>Limites à connaître : seuls les comptes annuels sont disponibles (pas de trimestres) ; un rapport apparaît dans le registre plusieurs semaines, parfois plusieurs mois, après sa publication ; les sociétés allemandes et suisses n’y figurent pas ; les sociétés européennes cotées aussi aux États-Unis (ASML, SAP, Novo Nordisk…) restent disponibles via leurs dépôts SEC. Les montants sont affichés dans la devise de publication de chaque société.</p>
        </div>
      </details>
      {recent.length > 0 && (
        <Section title="Données récemment actualisées" className="mt-12">
          <div className="rule-t">
            {recent.map((c) => (
              <Link key={c.ticker} href={`/companies/${encodeURIComponent(c.ticker)}`} className="flex items-center gap-4 px-2 py-2.5 rule-b hover:bg-surface-2/60">
                <span className="font-mono text-[12.5px] w-20 truncate">{c.ticker.length > 12 ? "LEI" : c.ticker}</span>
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
