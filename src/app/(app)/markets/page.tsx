import Link from "next/link";
import { currentUser } from "@/lib/server/auth";
import { getMacro, getQuotes } from "@/lib/server/providers/market";
import { JOBS, lastRuns, nextRun } from "@/lib/server/jobs/runner";
import { Empty } from "@/components/ui";
import { SyncButton } from "@/components/SyncButton";
import { MarketsView } from "@/components/markets/MarketsView";
import { dateFr } from "@/lib/format";

export const dynamic = "force-dynamic";
export const metadata = { title: "Marchés : indices, taux, devises, matières premières", description: "Indices boursiers, taux directeurs et obligataires, devises et matières premières, avec la source et l'heure de chaque cotation.", alternates: { canonical: "/markets" } };

export default async function Markets({ searchParams }: { searchParams: Promise<{ s?: string }> }) {
  const [{ s }, user, quotes, macro, runs] = await Promise.all([searchParams, currentUser(), getQuotes(), getMacro(), lastRuns()]);
  const q = runs.find((r) => r.job === "market_quotes");
  const m = runs.find((r) => r.job === "macro");
  const nq = nextRun(JOBS.market_quotes.cron);
  return (
    <div className="max-w-[1240px] mx-auto">
      <header className="flex flex-wrap items-end justify-between gap-4 pb-5 mb-8 rule-b">
        <div>
          <h1 className="display text-[40px] leading-none">Marchés</h1>
          <p className="text-ink-2 text-[14.5px] mt-2 max-w-2xl">Les grands indicateurs de l&apos;économie et de la Bourse : indices, secteurs, taux d&apos;intérêt, inflation, devises, matières premières et cryptoactifs. Chaque valeur indique sa source et sa date. Les cours ne sont pas en temps réel : ils sont actualisés plusieurs fois par jour. Un terme vous échappe ? <Link href="/lexique" className="underline underline-offset-2 text-ink">Voir le lexique</Link>.</p>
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
          <p>Calendrier des résultats, consensus et estimations d&apos;analystes.</p>
        </div>
        <div>
          <h2 className="font-medium text-ink mb-1.5">Sources</h2>
          <p>Cours : Yahoo Finance, différé. Taux et inflation : FRED, BLS, NY Fed, BCE.</p>
        </div>
      </section>
    </div>
  );
}
