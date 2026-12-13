import "server-only";
import { q, tx } from "../db";
import { refreshScreenerDataset } from "./index";
import type { ScreenerDataset, ScreenerRecord } from "./compute";
import { recordCheck } from "../verify/checks";

/** Weekly job: SEC XBRL frames → per-company records stored in screener_records (public shared data). */
export async function refreshScreener() {
  const { dataset } = await refreshScreenerDataset();
  const failed = dataset.frames.filter((f) => f.status !== "ok");
  const tickers = await q<{ cik: string; ticker: string }>("select cik, min(ticker) ticker from ticker_directory group by cik");
  const tByCik = new Map(tickers.map((t) => [t.cik, t.ticker]));
  const pad = (c: string | number) => String(c).padStart(10, "0");
  const rows = dataset.records.map((r) => [pad(r.cik), tByCik.get(pad(r.cik)) ?? null, r.entityName, JSON.stringify(r)]);
  await tx(async (t) => {
    // full snapshot replace inside one transaction: readers never see a half-written universe
    await t.query("truncate screener_records");
    for (let i = 0; i < rows.length; i += 2000) {
      const chunk = rows.slice(i, i + 2000);
      const values = chunk.map((_, k) => `($${k * 4 + 1}, $${k * 4 + 2}, $${k * 4 + 3}, $${k * 4 + 4}::jsonb, now())`).join(",");
      await t.query(`insert into screener_records (cik, ticker, name, record, computed_at) values ${values} on conflict (cik) do nothing`, chunk.flat());
    }
    await t.query(
      `insert into sync_runs (job, provider, trigger, status, started_at, finished_at, items, message, checkpoint)
       values ('screener_meta','sec','schedule','ok', now(), now(), $1, $2, $3::jsonb)`,
      [rows.length, dataset.methodNote.slice(0, 2000), JSON.stringify({ years: dataset.years, lastYear: dataset.lastYear, instantPeriod: dataset.instantPeriod, frames: dataset.frames })],
    );
  });
  if (failed.length) await recordCheck("screener", "frames", "missing", "warn", `${failed.length} frame(s) SEC indisponible(s) lors de l'actualisation du screener.`);
  return {
    status: (failed.length ? "partial" : "ok") as "partial" | "ok",
    message: `${rows.length} sociétés, ${dataset.frames.length - failed.length}/${dataset.frames.length} frames SEC`,
    items: rows.length,
  };
}

export type ScreenerMeta = Pick<ScreenerDataset, "years" | "lastYear" | "instantPeriod" | "methodNote" | "frames">;

export async function loadScreenerUniverse(): Promise<{ records: (ScreenerRecord & { ticker: string | null })[]; meta: ScreenerMeta | null; computedAt: string | null }> {
  const rows = await q<{ ticker: string | null; record: ScreenerRecord; computed_at: string }>("select ticker, record, computed_at from screener_records");
  const meta = await q<{ message: string; checkpoint: Omit<ScreenerMeta, "methodNote"> }>("select message, checkpoint from sync_runs where job = 'screener_meta' order by id desc limit 1");
  return {
    records: rows.map((r) => ({ ...r.record, ticker: r.ticker })),
    meta: meta[0] ? { ...meta[0].checkpoint, methodNote: meta[0].message } : null,
    computedAt: rows[0]?.computed_at ?? null,
  };
}
