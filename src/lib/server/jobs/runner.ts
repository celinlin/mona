import "server-only";
import { one, q } from "../db";

/**
 * Scheduled jobs. One planner only: GitHub Actions (.github/workflows/ingest.yml) calls
 * `npm run job -- <id>` on its own runners against the production database, so mona keeps
 * refreshing when no computer is on. In local self-hosted mode the in-process scheduler below
 * runs the same jobs. Jobs are idempotent (upserts + dedupe keys), log every run in sync_runs,
 * skip if the same job is already running (DB lock), and store checkpoints for long batches.
 */
export type JobId =
  | "market_quotes"
  | "macro"
  | "news"
  | "sec_directory"
  | "eu_directory"
  | "watchlist_filings"
  | "watchlist_facts"
  | "screener"
  | "documents"
  | "daily_brief"
  | "data_quality";

export type JobDef = { label: string; provider: string; cron: string; describe: string; manualMinIntervalMin: number; maxMinutes: number };

/** Cron expressions are UTC and mirror .github/workflows/ingest.yml (kept in sync by tests). */
export const JOBS: Record<JobId, JobDef> = {
  news: { label: "Actualités", provider: "news", cron: "17 */3 * * *", describe: "Flux RSS d'institutions et de médias : requêtes conditionnelles, déduplication, regroupement par sujet.", manualMinIntervalMin: 15, maxMinutes: 10 },
  market_quotes: { label: "Cours de marché", provider: "yahoo", cron: "17 */3 * * *", describe: "Indices, matières premières, cryptoactifs, secteurs (différé) + contrôle des valeurs atypiques.", manualMinIntervalMin: 10, maxMinutes: 10 },
  macro: { label: "Taux, inflation, devises", provider: "fred+ecb+bls+nyfed", cron: "41 5,17 * * *", describe: "BCE, FRED (relais BLS / Fed de New York) ; recoupement EUR/USD et Treasury 10 ans.", manualMinIntervalMin: 30, maxMinutes: 10 },
  sec_directory: { label: "Annuaire des émetteurs SEC", provider: "sec", cron: "23 4 * * 1", describe: "Tickers et CIK ; détection des changements de ticker.", manualMinIntervalMin: 720, maxMinutes: 10 },
  eu_directory: { label: "Annuaire des émetteurs européens (ESEF)", provider: "esef", cron: "37 4 * * *", describe: "Sociétés cotées en Europe dont le rapport annuel ESEF figure au registre de XBRL International. Parcours complet une fois par semaine, repris là où il s'est arrêté si le registre est lent.", manualMinIntervalMin: 720, maxMinutes: 15 },
  watchlist_filings: { label: "Publications des sociétés suivies", provider: "sec", cron: "47 */6 * * *", describe: "10-K, 10-Q, 20-F, 6-K, 8-K des sociétés suivies ; préparation des alertes.", manualMinIntervalMin: 15, maxMinutes: 15 },
  watchlist_facts: { label: "Données financières des sociétés suivies", provider: "sec", cron: "53 6 * * *", describe: "Faits XBRL, recalcul des indicateurs, alertes de variation et de critères.", manualMinIntervalMin: 60, maxMinutes: 20 },
  screener: { label: "Univers du screener", provider: "sec", cron: "11 3 * * 0", describe: "Frames XBRL SEC (toutes sociétés) : indicateurs de l'univers filtrable.", manualMinIntervalMin: 1440, maxMinutes: 30 },
  documents: { label: "Traitement des documents", provider: "local", cron: "7 */2 * * *", describe: "Documents importés en attente d'analyse.", manualMinIntervalMin: 1, maxMinutes: 15 },
  daily_brief: { label: "Briefing quotidien", provider: "local", cron: "5 5 * * *", describe: "Synthèse du matin à partir des données vérifiées.", manualMinIntervalMin: 10, maxMinutes: 5 },
  data_quality: { label: "Contrôle des données", provider: "local", cron: "29 6 * * *", describe: "Fraîcheur, provenance, contradictions, purge des données brutes anciennes.", manualMinIntervalMin: 30, maxMinutes: 5 },
};

export type JobResult = { status: "ok" | "partial" | "error" | "skipped"; message: string; items?: number; rejected?: number };

async function execute(job: JobId, runId: number): Promise<JobResult> {
  switch (job) {
    case "market_quotes": {
      const { syncMarketQuotes } = await import("../providers/market");
      const r = await syncMarketQuotes();
      return { status: r.errors.length ? (r.ok ? "partial" : "error") : "ok", message: r.errors.slice(0, 6).join(" · "), items: r.ok, rejected: r.rejected };
    }
    case "macro": {
      const { syncMacro } = await import("../providers/market");
      const r = await syncMacro();
      return { status: r.errors.length ? (r.ok ? "partial" : "error") : "ok", message: r.errors.slice(0, 6).join(" · "), items: r.ok, rejected: r.rejected };
    }
    case "news": {
      const { ingestNews } = await import("../news/ingest");
      return ingestNews();
    }
    case "sec_directory": {
      const { syncTickerDirectory } = await import("../providers/sec");
      return { status: "ok", message: "", items: await syncTickerDirectory() };
    }
    case "eu_directory": {
      const { syncEuDirectory } = await import("../providers/esef");
      // resume an unfinished pass; start a new one only once a week
      const prev = await one<{ checkpoint: { nextPage?: number } | null; status: string; finished_at: string | null }>(
        "select checkpoint, status, finished_at from sync_runs where job = 'eu_directory' and id < $1 and status in ('ok','partial','error') order by id desc limit 1",
        [runId],
      );
      const resume = prev?.checkpoint?.nextPage ?? null;
      const lastFull = await one<{ finished_at: string }>("select finished_at from sync_runs where job = 'eu_directory' and status = 'ok' and items > 0 order by id desc limit 1");
      if (!resume && lastFull && Date.now() - Date.parse(lastFull.finished_at) < 6 * 86400e3) return { status: "ok", message: "Annuaire à jour (parcours complet de moins de 7 jours).", items: 0 };
      const save = (nextPage: number | null) => q("update sync_runs set checkpoint = $1::jsonb where id = $2", [JSON.stringify(nextPage ? { nextPage } : {}), runId]);
      try {
        const r = await syncEuDirectory({ startPage: resume ?? 1, budgetMs: (Number(process.env.MONA_EU_DIRECTORY_BUDGET_MIN) || JOBS.eu_directory.maxMinutes - 3) * 60e3, onPage: async (n) => void (await save(n)) });
        await save(r.nextPage);
        return r.nextPage
          ? { status: "partial", message: `Parcours interrompu à la page ${r.nextPage} (délai) : reprise au prochain passage.`, items: r.items }
          : { status: "ok", message: resume ? `Parcours terminé (reprise depuis la page ${resume}).` : "", items: r.items };
      } catch (e) {
        return { status: "error", message: `${(e as Error).message} — reprise au prochain passage.`, items: 0 };
      }
    }
    case "watchlist_filings": {
      const { syncCompanyProfile } = await import("../providers/sec");
      const { checkWatchlistAlerts } = await import("../alerts");
      const { ensureEuCompany } = await import("../providers/esef");
      const cos = await q<{ id: number; cik: string }>("select distinct c.id, c.cik from watchlist_items w join companies c on c.id = w.company_id");
      const errs: string[] = [];
      for (const c of cos) {
        try {
          // European issuers: new annual reports are picked up from the ESEF registry (checked once a day at most)
          if (c.cik.startsWith("LEI:")) await ensureEuCompany(c.cik.slice(4), { refreshAfterHours: 20, budgetMs: 120000 });
          else await syncCompanyProfile(c.cik);
        } catch (e) {
          errs.push((e as Error).message);
        }
      }
      const alerts = await checkWatchlistAlerts("filings");
      return { status: errs.length ? (errs.length < cos.length ? "partial" : "error") : "ok", message: errs.slice(0, 4).join(" · ") || `${cos.length} sociétés vérifiées, ${alerts} alerte(s)`, items: cos.length };
    }
    case "watchlist_facts": {
      const { syncCompanyFacts } = await import("../providers/sec");
      const { checkWatchlistAlerts } = await import("../alerts");
      const cos = await q<{ id: number }>("select distinct c.id from watchlist_items w join companies c on c.id = w.company_id where c.source = 'sec' order by c.id");
      // checkpoint: resume after the last company processed by an interrupted run
      const prev = await one<{ checkpoint: { lastId?: number } | null; status: string }>(
        "select checkpoint, status from sync_runs where job = 'watchlist_facts' and id < $1 order by id desc limit 1",
        [runId],
      );
      const resumeAfter = prev && prev.status === "error" && prev.checkpoint?.lastId ? prev.checkpoint.lastId : 0;
      const errs: string[] = [];
      let items = 0;
      for (const c of cos.filter((x) => x.id > resumeAfter)) {
        try {
          items += await syncCompanyFacts(c.id);
        } catch (e) {
          errs.push((e as Error).message);
        }
        await q("update sync_runs set checkpoint = $1::jsonb where id = $2", [JSON.stringify({ lastId: c.id }), runId]);
      }
      await checkWatchlistAlerts("facts");
      return { status: errs.length ? "partial" : "ok", message: errs.slice(0, 4).join(" · ") || `${cos.length} sociétés recalculées${resumeAfter ? " (reprise après interruption)" : ""}`, items };
    }
    case "screener": {
      const { refreshScreener } = await import("../screener/ingest");
      return refreshScreener();
    }
    case "documents": {
      const { processQueue } = await import("../documents/store");
      const n = await processQueue(10);
      return { status: "ok", message: `${n} document(s) traité(s)`, items: n };
    }
    case "daily_brief": {
      const { generateBriefSnapshot } = await import("../brief");
      return { status: "ok", message: "", items: await generateBriefSnapshot() };
    }
    case "data_quality": {
      const { runDataQuality } = await import("../verify/quality");
      return runDataQuality();
    }
  }
}

/**
 * Runs one job with a database lock (no two concurrent runs of the same job, across processes).
 * `trigger` = schedule | manual | read. Manual triggers are rate-limited per job.
 */
export async function runJob(job: JobId, trigger: "schedule" | "manual" | "read" = "schedule"): Promise<JobResult> {
  const def = JOBS[job];
  const running = await one<{ id: number }>(
    `select id from sync_runs where job = $1 and status = 'running' and started_at > now() - ($2 || ' minutes')::interval order by id desc limit 1`,
    [job, String(def.maxMinutes)],
  );
  if (running) return { status: "skipped", message: "Déjà en cours" };
  if (trigger === "manual") {
    const last = await one<{ started_at: string }>("select started_at from sync_runs where job = $1 and trigger = 'manual' order by id desc limit 1", [job]);
    if (last && Date.now() - Date.parse(last.started_at) < def.manualMinIntervalMin * 60e3) {
      const wait = Math.ceil((def.manualMinIntervalMin * 60e3 - (Date.now() - Date.parse(last.started_at))) / 60e3);
      return { status: "skipped", message: `Limite de fréquence : réessayez dans ${wait} min (respect des quotas des fournisseurs).` };
    }
  }
  // stale "running" rows (crashed process) are closed before starting
  await q(`update sync_runs set status = 'error', finished_at = now(), message = 'Interrompu (délai dépassé)' where job = $1 and status = 'running'`, [job]);
  const row = await one<{ id: number }>("insert into sync_runs (job, provider, trigger, status, started_at) values ($1,$2,$3,'running', now()) returning id", [job, def.provider, trigger]);
  const id = row!.id;
  let result: JobResult;
  try {
    result = await execute(job, id);
  } catch (e) {
    result = { status: "error", message: (e as Error).message.slice(0, 500) };
  }
  await q("update sync_runs set status = $1, finished_at = now(), items = $2, rejected = $3, message = $4 where id = $5", [
    result.status,
    result.items ?? 0,
    result.rejected ?? 0,
    result.message || null,
    id,
  ]);
  return result;
}

export type RunRow = { id: number; job: JobId; provider: string; trigger: string; status: string; started_at: string; finished_at: string | null; items: number; rejected: number; message: string | null };

export async function lastRuns(): Promise<RunRow[]> {
  return q<RunRow>(`select distinct on (job) * from sync_runs order by job, id desc`);
}
export async function runHistory(limit = 60): Promise<RunRow[]> {
  return q<RunRow>("select * from sync_runs order by id desc limit $1", [limit]);
}
export async function lastSuccess(job: JobId): Promise<string | null> {
  const r = await one<{ finished_at: string }>("select finished_at from sync_runs where job = $1 and status in ('ok','partial') order by id desc limit 1", [job]);
  return r?.finished_at ?? null;
}

// ───────────────────────── minimal cron (UTC) for "next run" display and the local scheduler ─────────────────────────
function field(spec: string, min: number, max: number): number[] {
  const out = new Set<number>();
  for (const part of spec.split(",")) {
    const [range, stepS] = part.split("/");
    const step = stepS ? Number(stepS) : 1;
    const [a, b] = range === "*" ? [min, max] : range.includes("-") ? range.split("-").map(Number) : [Number(range), stepS ? max : Number(range)];
    for (let v = a; v <= b; v += step) out.add(v);
  }
  return [...out].sort((x, y) => x - y);
}
export function nextRun(cron: string, from = new Date()): Date {
  const [mi, ho, dom, mo, dow] = cron.split(/\s+/);
  const M = field(mi, 0, 59), H = field(ho, 0, 23), D = field(dom, 1, 31), MO = field(mo, 1, 12), W = field(dow, 0, 6);
  const t = new Date(from.getTime());
  t.setUTCSeconds(0, 0);
  t.setUTCMinutes(t.getUTCMinutes() + 1);
  for (let i = 0; i < 60 * 24 * 370; i++) {
    if (M.includes(t.getUTCMinutes()) && H.includes(t.getUTCHours()) && D.includes(t.getUTCDate()) && MO.includes(t.getUTCMonth() + 1) && W.includes(t.getUTCDay())) return t;
    t.setUTCMinutes(t.getUTCMinutes() + 1);
  }
  return t;
}

export function parisTime(d = new Date()) {
  return new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
}
export function parisDate(d = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(d);
}

declare global {
   
  var __monaScheduler: NodeJS.Timeout | undefined;
}

/**
 * In-process scheduler for self-hosted local mode only. Disabled on Vercel and whenever
 * MONA_SCHEDULER=off (production uses GitHub Actions — never two planners for the same jobs).
 */
export function startScheduler() {
  if (globalThis.__monaScheduler || process.env.VERCEL || process.env.MONA_SCHEDULER === "off" || process.env.DATABASE_URL || process.env.POSTGRES_URL) return;
  const tick = async () => {
    for (const [job, cfg] of Object.entries(JOBS) as [JobId, JobDef][]) {
      const last = await one<{ started_at: string }>("select started_at from sync_runs where job = $1 order by id desc limit 1", [job]);
      const due = !last || nextRun(cfg.cron, new Date(last.started_at)).getTime() <= Date.now();
      if (!due) continue;
      if (job === "documents" && !(await one("select 1 from documents where status = 'queued' limit 1"))) continue;
      if ((job === "watchlist_filings" || job === "watchlist_facts") && !(await one("select 1 from watchlist_items limit 1"))) continue;
      await runJob(job).catch(() => undefined);
    }
  };
  globalThis.__monaScheduler = setInterval(() => void tick().catch(() => undefined), 60e3);
  setTimeout(() => void tick().catch(() => undefined), 5000);
}
