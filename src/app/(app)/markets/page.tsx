import { currentUser } from "@/lib/server/auth";
import { getMacro, getQuotes } from "@/lib/server/providers/market";
import { JOBS, lastRuns, nextRun } from "@/lib/server/jobs/runner";
import { Empty } from "@/components/ui";
import { SyncButton } from "@/components/SyncButton";
import { MarketsView } from "@/components/markets/MarketsView";
import { dateFr } from "@/lib/format";

export const dynamic = "force-dynamic";
export const metadata = { title: "Markets" };

export default async function Markets({ searchParams }: { searchParams: Promise<{ s?: string }> }) {
  const [{ s }, user, quotes, macro, runs] = await Promise.all([searchParams, currentUser(), getQuotes(), getMacro(), lastRuns()]);
  const q = runs.find((r) => r.job === "market_quotes");
  const m = runs.find((r) => r.job === "macro");
  const nq = nextRun(JOBS.market_quotes.cron);
  return (
    <div className="max-w-[1240px] mx-auto">
      <header className="flex flex-wrap items-end justify-between gap-4 pb-5 mb-8 rule-b">
        <div>
          <h1 className="display text-[40px] leading-none">Markets</h1>
          <p className="text-ink-2 text-[14.5px] mt-2 max-w-2xl">Indices, secteurs, taux, inflation, devises, matières premières et cryptoactifs. Chaque valeur indique sa source, sa date d&apos;observation et sa latence. Les cours sont différés : aucune donnée n&apos;est présentée comme « en direct ».</p>
        </div>
        <div className="text-right text-[12px] text-ink-3 space-y-1">
          <div>Cours : {q?.finished_at ? `synchronisés le ${dateFr(q.finished_at, true)}` : "jamais synchronisés"}{q && q.status !== "ok" ? <span className="text-warn"> · {q.status === "error" ? "Synchronisation en échec" : q.status}</span> : null}</div>
          <div>Macro : {m?.finished_at ? `synchronisée le ${dateFr(m.finished_at, true)}` : "jamais synchronisée"}{m && m.status !== "ok" ? <span className="text-warn"> · {m.status === "error" ? "Synchronisation en échec" : m.status}</span> : null}</div>
          {nq && <div>Prochaine actualisation planifiée : {dateFr(nq.toISOString(), true)}</div>}
          {user && <div className="pt-1"><SyncButton job="all" small /></div>}
        </div>
      </header>
      {!quotes.length && !macro.some((x) => x.value != null) ? (
        <Empty title="Donnée indisponible" action={user ? <SyncButton job="all" label="Synchroniser maintenant" /> : undefined}>
          Aucune synchronisation n&apos;a encore abouti. Les données apparaîtront après la prochaine exécution planifiée.
        </Empty>
      ) : (
        <MarketsView quotes={quotes} macro={macro} initial={s ?? "^GSPC"} />
      )}
      <section className="mt-14 pt-6 rule-t grid md:grid-cols-2 gap-8 text-[13px] text-ink-2 leading-relaxed">
        <div>
          <h2 className="font-medium text-ink mb-1.5">Non couvert</h2>
          <p>Calendrier des résultats, consensus et estimations d&apos;analystes : aucune source gratuite et autorisée n&apos;est connectée. mona. n&apos;affiche pas de données de substitution. Les publications réelles des sociétés (10-K, 10-Q, 8-K) proviennent de SEC EDGAR.</p>
        </div>
        <div>
          <h2 className="font-medium text-ink mb-1.5">Sources</h2>
          <p>Cours : Yahoo Finance (différé, non officiel, source secondaire). Taux et inflation : FRED, BLS, NY Fed, BCE (sources primaires). Les écarts entre sources sont signalés « Donnée contradictoire ». Détails dans Réglages → Santé des données.</p>
        </div>
      </section>
    </div>
  );
}
