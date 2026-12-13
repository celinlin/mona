import { authMode, getSetting, requireUser } from "@/lib/server/auth";
import { PROVIDERS } from "@/lib/server/providers/registry";
import { JOBS, lastRuns, nextRun, runHistory, type JobId } from "@/lib/server/jobs/runner";
import { healthStats } from "@/lib/server/verify/quality";
import { DAILY_QUOTA } from "@/lib/server/providers/http";
import { storageKind } from "@/lib/server/storage";
import { PageHeader, Section } from "@/components/ui";
import { SyncButton } from "@/components/SyncButton";
import { AccountActions, PrivacyToggles } from "@/components/AccountActions";
import { ago, dateFr } from "@/lib/format";

export const dynamic = "force-dynamic";
export const metadata = { title: "Settings" };

const STATUS: Record<string, { label: string; cls: string }> = {
  ok: { label: "Réussie", cls: "text-up" },
  partial: { label: "Partielle", cls: "text-warn" },
  error: { label: "Synchronisation en échec", cls: "text-down" },
  running: { label: "En cours", cls: "text-info" },
  skipped: { label: "Ignorée", cls: "text-ink-3" },
};
const MANUAL: JobId[] = ["market_quotes", "macro", "news", "watchlist_filings", "watchlist_facts", "documents", "data_quality"];
const nf = (x: number, d: number) => x.toLocaleString("fr-FR", { minimumFractionDigits: d, maximumFractionDigits: d });
const bytes = (n: number | null) => (n == null ? "Donnée indisponible" : n > 1e9 ? `${nf(n / 1e9, 2)} Go` : `${nf(n / 1e6, 1)} Mo`);

export default async function Settings() {
  const user = await requireUser();
  const [runs, history, health, aiSend, aiOn] = await Promise.all([lastRuns(), runHistory(40), healthStats(), getSetting(user.id, "ai_send_documents", false), getSetting(user.id, "ai_enabled", true)]);
  const aiConfigured = !!process.env.ANTHROPIC_API_KEY && process.env.MONA_AI !== "off";
  const mode = authMode();
  const scheduler = process.env.VERCEL && process.env.MONA_EXTERNAL_SCHEDULER !== "1" ? "actualisation à la visite (Vercel), selon la cadence de chaque tâche" : process.env.GITHUB_ACTIONS || process.env.DATABASE_URL ? "GitHub Actions (planification serveur)" : process.env.MONA_SCHEDULER === "off" ? "désactivé sur cette instance" : "planificateur local du serveur Node";
  const usageByProvider = new Map<string, { calls: number; errors: number }>();
  const today = new Date().toISOString().slice(0, 10);
  for (const u of health.usage) if (u.day === today) usageByProvider.set(u.provider, { calls: u.calls, errors: u.errors });
  const checkCount = (s: string) => health.checks.find((c) => c.status === s)?.n ?? 0;

  return (
    <div className="max-w-[1100px] mx-auto space-y-14">
      <PageHeader title="Settings" sub={`Connecté en tant que ${user.email}. Santé des données, sources, synchronisations, confidentialité et compte.`} />

      <Section title="Santé des données">
        <div className="grid grid-cols-2 md:grid-cols-4 rule-t rule-b">
          {health.provenance.map((p) => (
            <div key={p.label} className="py-3 pr-4">
              <div className="text-[12px] text-ink-3">{p.label}</div>
              <div className="num text-[22px] leading-tight mt-0.5">{p.total ? `${nf((p.withSource / p.total) * 100, 1)} %` : "—"}</div>
              <div className="text-[11px] text-ink-3">{p.withSource.toLocaleString("fr-FR")} / {p.total.toLocaleString("fr-FR")} avec provenance complète</div>
            </div>
          ))}
        </div>
        <div className="grid md:grid-cols-2 gap-10 mt-6">
          <div>
            <h3 className="text-[13px] font-medium mb-2">Couverture</h3>
            {health.coverage.map((c) => (
              <div key={c.label} className="flex justify-between text-[13px] py-1 rule-b">
                <span className="text-ink-2">{c.label}</span>
                <span className="num">{c.value.toLocaleString("fr-FR")}</span>
              </div>
            ))}
            <div className="flex justify-between text-[13px] py-1 rule-b"><span className="text-ink-2">Taille de la base</span><span className="num">{bytes(health.dbBytes)}</span></div>
            <div className="flex justify-between text-[13px] py-1 rule-b"><span className="text-ink-2">Documents stockés ({storageKind() === "supabase" ? "Supabase Storage, privé" : "disque local"})</span><span className="num">{bytes(health.documentsBytes)}</span></div>
          </div>
          <div>
            <h3 className="text-[13px] font-medium mb-2">Contrôles des 7 derniers jours</h3>
            <div className="flex gap-6 text-[13px] mb-3">
              <span><span className="num text-up">{checkCount("pass")}</span> conformes</span>
              <span><span className="num text-warn">{checkCount("warn")}</span> avertissements</span>
              <span><span className="num text-down">{checkCount("fail")}</span> rejets</span>
            </div>
            <ul className="text-[12.5px] space-y-1.5 max-h-[260px] overflow-y-auto scroll-thin">
              {health.recentIssues.map((i, k) => (
                <li key={k} className="leading-snug">
                  <span className={i.status === "fail" ? "text-down" : "text-warn"}>{i.domain}/{i.subject}</span> <span className="text-ink-2">— {i.message}</span> <span className="text-ink-3 text-[11px]">{ago(i.created_at)}</span>
                </li>
              ))}
              {!health.recentIssues.length && <li className="text-ink-3">Aucune anomalie enregistrée.</li>}
            </ul>
          </div>
        </div>
      </Section>

      <Section title="Synchronisations" aside={`Planification : ${scheduler} · heures en Europe/Paris`}>
        <div className="overflow-x-auto scroll-thin rule-t">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="rule-b text-ink-3 text-left">
                <th className="py-2 pr-3 font-normal">Tâche</th>
                <th className="py-2 px-3 font-normal">Dernière exécution</th>
                <th className="py-2 px-3 font-normal">Statut</th>
                <th className="py-2 px-3 font-normal text-right">Reçus / rejetés</th>
                <th className="py-2 px-3 font-normal">Prochaine</th>
                <th className="py-2 pl-3" />
              </tr>
            </thead>
            <tbody>
              {(Object.entries(JOBS) as [JobId, (typeof JOBS)[JobId]][]).map(([id, j]) => {
                const r = runs.find((x) => x.job === id);
                const st = r ? STATUS[r.status] ?? { label: r.status, cls: "" } : null;
                return (
                  <tr key={id} className="rule-b align-top">
                    <td className="py-2 pr-3">
                      <div>{j.label}</div>
                      <div className="text-[11.5px] text-ink-3 max-w-[340px]">{j.describe}</div>
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap text-ink-2">{r ? dateFr(r.started_at, true) : "Jamais"}{r && <div className="text-[11px] text-ink-3">{r.trigger === "manual" ? "manuelle" : "planifiée"}</div>}</td>
                    <td className="py-2 px-3">{st ? <span className={st.cls} title={r?.message ?? ""}>{st.label}</span> : <span className="text-ink-3">—</span>}{r?.message && r.status !== "ok" && <div className="text-[11px] text-ink-3 max-w-[260px] line-clamp-2">{r.message}</div>}</td>
                    <td className="py-2 px-3 text-right num">{r ? `${r.items} / ${r.rejected ?? 0}` : "—"}</td>
                    <td className="py-2 px-3 whitespace-nowrap text-ink-2">{dateFr(nextRun(j.cron).toISOString(), true)}</td>
                    <td className="py-2 pl-3 text-right">{MANUAL.includes(id) && <SyncButton job={id} label="Lancer" small />}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="text-[12px] text-ink-3 mt-2">Les lancements manuels sont limités (intervalle minimal par tâche) pour respecter les quotas des fournisseurs. Une tâche déjà en cours n&apos;est jamais relancée en parallèle. En cas d&apos;échec d&apos;une source, la dernière valeur valide reste affichée avec sa date réelle.</p>
        <details className="mt-4">
          <summary className="text-[13px] cursor-pointer">Historique des {history.length} dernières exécutions</summary>
          <ul className="mt-2 text-[12.5px] space-y-1">
            {history.map((h) => (
              <li key={h.id} className="flex flex-wrap gap-x-3">
                <span className="text-ink-3 num w-36">{dateFr(h.started_at, true)}</span>
                <span className="w-56">{JOBS[h.job]?.label ?? h.job}</span>
                <span className={STATUS[h.status]?.cls}>{STATUS[h.status]?.label ?? h.status}</span>
                <span className="text-ink-3 num">{h.items} reçus · {h.rejected ?? 0} rejetés</span>
                {h.message && <span className="text-ink-3 truncate max-w-[420px]">{h.message}</span>}
              </li>
            ))}
          </ul>
        </details>
      </Section>

      <Section title="Sources">
        <div className="rule-t">
          {PROVIDERS.map((p) => {
            const use = usageByProvider.get(p.usageId ?? p.id);
            const quota = DAILY_QUOTA[p.usageId ?? p.id];
            return (
              <div key={p.id} className="py-3 rule-b grid md:grid-cols-[1fr_220px] gap-3">
                <div>
                  <div className="flex flex-wrap items-baseline gap-2">
                    <a href={p.url} target="_blank" rel="noreferrer" className="text-[14px] font-medium hover:underline">{p.name}</a>
                    <span className="text-[11.5px] text-ink-3">{p.official ? "source officielle" : "source tierce"}</span>
                  </div>
                  <div className="text-[12.5px] text-ink-2 mt-0.5">{p.coverage}</div>
                  <div className="text-[11.5px] text-ink-3 mt-0.5">Latence : {p.latency} · Licence : {p.licence}</div>
                </div>
                <div className="md:text-right text-[12.5px]">
                  {p.enabled() ? <span className="text-up">Configurée</span> : <span className="text-warn">{p.requiresKey ? `Non configurée (${p.requiresKey})` : "Désactivée"}</span>}
                  <div className="text-ink-3 text-[11.5px] num">
                    Aujourd&apos;hui : {use ? `${use.calls} appels${use.errors ? `, ${use.errors} erreurs` : ""}` : "aucun appel"}
                    {quota ? ` · quota ${quota}/j${use && use.calls >= quota ? " — Quota API atteint" : ""}` : ""}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
        <p className="text-[12px] text-ink-3 mt-2">Les clés API sont lues côté serveur uniquement (variables d&apos;environnement) et ne sont jamais transmises au navigateur ni stockées dans le dépôt.</p>
      </Section>

      <Section title="Confidentialité">
        <PrivacyToggles aiSendDocuments={aiSend} aiEnabled={aiOn} aiConfigured={aiConfigured} />
        <div className="text-[12.5px] text-ink-2 mt-4 space-y-1.5 leading-relaxed max-w-3xl">
          <p><strong className="font-medium text-ink">Où sont vos données.</strong> {mode === "supabase" ? "Vos documents, notes, transactions et réglages sont stockés dans la base Supabase de cette instance (stockage privé, accès limité à votre compte par des règles de sécurité de la base)." : "Vos données privées sont stockées dans la base locale de cette instance."} Les fichiers importés dans Analytics restent dans votre navigateur (IndexedDB) et ne sont jamais envoyés au serveur.</p>
          <p>À la déconnexion, les caches locaux de mona. (stockage du navigateur, Cache Storage) sont effacés de cet appareil. Les jeux de données que vous avez choisi de « conserver sur cet appareil » dans Analytics restent dans votre navigateur jusqu&apos;à ce que vous les supprimiez (bouton « Tout effacer »).</p>
        </div>
      </Section>

      <Section title="Compte">
        <AccountActions mode={mode} />
        <form action="/logout" method="post" className="mt-8">
          <button className="h-9 px-3 rounded-md border border-line text-[13px] hover:border-ink">Se déconnecter</button>
        </form>
      </Section>
    </div>
  );
}
