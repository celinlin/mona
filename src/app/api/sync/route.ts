import { NextResponse } from "next/server";
import { apiUser } from "@/lib/server/auth";
import { JOBS, runJob, type JobId } from "@/lib/server/jobs/runner";

export const maxDuration = 60;

/**
 * Manual, rate-limited synchronisation (signed-in users only). Each job has a minimum interval between
 * manual runs (JOBS[job].manualMinIntervalMin) so provider quotas are respected; a job already running
 * (scheduled or manual) is never started twice.
 */
export async function POST(req: Request) {
  const u = await apiUser();
  if (!u) return NextResponse.json({ error: "Connexion requise pour lancer une synchronisation" }, { status: 401 });
  const { job } = (await req.json().catch(() => ({}))) as { job?: string };
  const jobs = job === "all" ? (["market_quotes", "macro", "news"] as JobId[]) : job && job in JOBS && job !== "screener" ? [job as JobId] : [];
  if (!jobs.length) return NextResponse.json({ error: "Tâche inconnue ou non déclenchable manuellement" }, { status: 400 });
  const results: Record<string, unknown> = {};
  for (const j of jobs) results[j] = await runJob(j, "manual");
  return NextResponse.json(results);
}
