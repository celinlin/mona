import Link from "next/link";
import { requireUser } from "@/lib/server/auth";
import { asUser, q } from "@/lib/server/db";
import { getCompany, seriesFor } from "@/lib/server/fundamentals/service";
import { latest } from "@/lib/server/fundamentals/metrics";
import { listAlerts, describeFiling } from "@/lib/server/alerts";
import { portfolioReport } from "@/lib/server/portfolio";
import { PageHeader } from "@/components/ui";
import { SyncButton } from "@/components/SyncButton";
import { WatchlistView, type WatchRow } from "@/components/watchlist/WatchlistView";
import { PortfolioView } from "@/components/portfolio/PortfolioView";

export const dynamic = "force-dynamic";
export const metadata = { title: "Portfolio" };

const TABS = [
  ["positions", "Positions & performance"],
  ["watchlist", "Watchlist & alertes"],
] as const;

async function watchRows(userId: string): Promise<WatchRow[]> {
  const items = await asUser(userId, (t) =>
    t.query<{ company_id: number; thesis_group: string; note: string | null; added_at: string }>(
      "select company_id, thesis_group, note, added_at from watchlist_items where user_id = $1 order by thesis_group, added_at",
      [userId],
    ),
  );
  const rules = await asUser(userId, (t) => t.query<{ id: number; company_id: number; params: unknown }>("select id, company_id, params from alert_rules where user_id = $1 and active", [userId]));
  const out: WatchRow[] = [];
  for (const it of items) {
    const c = await getCompany(it.company_id);
    if (!c) continue;
    const [t, a] = await Promise.all([seriesFor(c, "ttm"), seriesFor(c, "annual")]);
    const pick = (k: string) => {
      const p = latest(t[k]) ?? latest(a[k]);
      return p ? { v: p.value, p: p.period } : null;
    };
    const [f] = await q<{ form: string; filing_date: string; items: string | null; url: string }>(
      "select form, filing_date, items, url from filings where company_id = $1 and form in ('10-K','10-Q','20-F','8-K','6-K','40-F') order by filing_date desc limit 1",
      [c.id],
    );
    out.push({
      ticker: c.ticker, name: c.name, currency: c.reporting_currency, group: it.thesis_group, note: it.note, addedAt: it.added_at,
      revenue: pick("revenue"), growth: pick("revenue_growth"), opMargin: pick("operating_margin"), fcfMargin: pick("fcf_margin"), roic: pick("roic"), ndEbitda: pick("net_debt_to_ebitda"),
      lastFiling: f ? { label: describeFiling(f.form, f.items), date: f.filing_date, url: f.url } : null,
      rules: rules
        .filter((r) => r.company_id === c.id)
        .map((r) => ({ id: r.id, ...((typeof r.params === "string" ? JSON.parse(r.params) : r.params) as { metric: string; op: string; value: number; label?: string }) })),
    });
  }
  return out;
}

export default async function Portfolio({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const user = await requireUser();
  const { tab = "positions" } = await searchParams;
  return (
    <div className="max-w-[1240px] mx-auto">
      <PageHeader
        title="Portfolio"
        sub="Espace privé : vos transactions, positions, sociétés suivies et alertes ne sont visibles que par vous (règles de sécurité appliquées par la base de données)."
        right={tab === "watchlist" ? <SyncButton job="watchlist_filings" label="Vérifier les publications" /> : undefined}
      />
      <nav className="flex gap-1 rule-b mb-8" aria-label="Sections">
        {TABS.map(([id, label]) => (
          <Link key={id} href={`/portfolio?tab=${id}`} aria-current={tab === id ? "page" : undefined} className={`h-10 px-3 flex items-center text-[13.5px] border-b-2 -mb-px ${tab === id ? "border-ink text-ink font-medium" : "border-transparent text-ink-2 hover:text-ink"}`}>
            {label}
          </Link>
        ))}
      </nav>
      {tab === "watchlist" ? (
        <WatchlistView rows={await watchRows(user.id)} alerts={await listAlerts(user.id, 80)} />
      ) : (
        <PortfolioView report={await portfolioReport(user.id)} />
      )}
    </div>
  );
}
