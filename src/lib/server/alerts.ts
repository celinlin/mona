import "server-only";
import { asUser, q } from "./db";
import { getCompany, seriesFor } from "./fundamentals/service";
import { latest } from "./fundamentals/metrics";

const RESULT_FORMS = new Set(["10-K", "10-Q", "20-F", "40-F", "6-K", "8-K", "10-K/A", "10-Q/A", "20-F/A", "ESEF"]);

export const FORM_LABEL: Record<string, string> = {
  "10-K": "Rapport annuel (10-K)",
  ESEF: "Rapport financier annuel (ESEF)",
  "10-Q": "Rapport trimestriel (10-Q)",
  "20-F": "Rapport annuel émetteur étranger (20-F)",
  "40-F": "Rapport annuel (40-F)",
  "6-K": "Communication émetteur étranger (6-K)",
  "8-K": "Événement important (8-K)",
};

export function describeFiling(form: string, items: string | null) {
  if (form === "8-K" && items?.split(",").includes("2.02")) return "Publication de résultats (8-K, item 2.02)";
  if (form === "8-K" && items?.split(",").includes("5.02")) return "Changement de dirigeants (8-K, item 5.02)";
  if (form === "8-K" && items?.split(",").includes("1.01")) return "Accord important (8-K, item 1.01)";
  if (form === "8-K" && items?.split(",").includes("2.01")) return "Acquisition ou cession (8-K, item 2.01)";
  return FORM_LABEL[form] ?? form;
}

type WatchRow = { user_id: string; company_id: number; added_at: string; ticker: string; name: string };

/**
 * Creates in-app alert events for every user's watchlist (scheduled job, service context).
 * Writes go through asUser(owner) so RLS still applies. Dedupe keys make the job idempotent.
 */
export async function checkWatchlistAlerts(scope: "filings" | "facts"): Promise<number> {
  const items = await q<WatchRow>(
    "select w.user_id, w.company_id, w.added_at, c.ticker, c.name from watchlist_items w join companies c on c.id = w.company_id",
  );
  let n = 0;
  const insert = async (it: WatchRow, ev: { rule?: number | null; kind: string; title: string; body: string; url: string; key: string }) => {
    const r = await asUser(it.user_id, (t) =>
      t.query(
        `insert into alert_events (user_id, rule_id, company_id, kind, title, body, source_url, dedupe_key)
         values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict (user_id, dedupe_key) do nothing returning id`,
        [it.user_id, ev.rule ?? null, it.company_id, ev.kind, ev.title, ev.body, ev.url, ev.key],
      ),
    );
    n += r.length;
  };
  for (const it of items) {
    if (scope === "filings") {
      const fs = await q<{ accession: string; form: string; filing_date: string; items: string | null; url: string }>(
        "select accession, form, filing_date, items, url from filings where company_id = $1 and filing_date >= ($2::date - 3) order by filing_date desc limit 20",
        [it.company_id, it.added_at.slice(0, 10)],
      );
      for (const f of fs) {
        if (!RESULT_FORMS.has(f.form)) continue;
        if (f.form === "8-K" && !/(2\.02|5\.02|1\.01|2\.01|8\.01)/.test(f.items ?? "")) continue;
        await insert(it, { kind: "filing", title: `${it.ticker} — ${describeFiling(f.form, f.items)}`, body: f.form === "ESEF" ? `Rapport annuel publié le ${f.filing_date} (registre ESEF).` : `Déposé le ${f.filing_date} auprès de la SEC.`, url: f.url, key: `filing:${f.accession}` });
      }
    } else {
      const c = await getCompany(it.company_id);
      if (!c) continue;
      const s = await seriesFor(c, "annual");
      const fcf = s.fcf ?? [];
      const last = latest(fcf);
      const prev = last && fcf.find((p) => p.fiscalYear === last.fiscalYear - 1 && p.value != null);
      if (last && prev && prev.value && Math.abs(last.value! / prev.value - 1) >= 0.25) {
        const pct = ((last.value! / prev.value - 1) * 100).toFixed(0);
        await insert(it, {
          kind: "metric",
          title: `${it.ticker} — free cash-flow ${Number(pct) > 0 ? "+" : ""}${pct} % sur ${last.period}`,
          body: `Variation calculée : FCF ${last.period} vs ${prev.period} (cash-flow opérationnel − CAPEX, données SEC).`,
          url: `/companies/${it.ticker}?metric=fcf`,
          key: `fcf:${it.company_id}:${last.period}`,
        });
      }
      const rules = await asUser(it.user_id, (t) =>
        t.query<{ id: number; params: { metric: string; op: ">=" | "<="; value: number; label?: string } }>(
          "select id, params from alert_rules where user_id = $1 and company_id = $2 and active and kind = 'threshold'",
          [it.user_id, it.company_id],
        ),
      );
      for (const rule of rules) {
        const p = rule.params;
        const v = latest(s[p.metric]);
        if (!v || v.value == null) continue;
        const ok = p.op === ">=" ? v.value >= p.value : v.value <= p.value;
        if (!ok)
          await insert(it, {
            rule: rule.id,
            kind: "criterion",
            title: `${it.ticker} ne respecte plus : ${p.label ?? `${p.metric} ${p.op} ${p.value}`}`,
            body: `Valeur ${v.period} : ${v.value.toLocaleString("fr-FR", { maximumFractionDigits: 4 })}.`,
            url: `/companies/${it.ticker}?metric=${p.metric}`,
            key: `rule:${rule.id}:${v.period}`,
          });
      }
    }
  }
  return n;
}

export async function listAlerts(userId: string, limit = 50) {
  return asUser(userId, (t) =>
    t.query<{ id: number; kind: string; title: string; body: string | null; source_url: string | null; created_at: string; read_at: string | null; ticker: string | null }>(
      "select a.id, a.kind, a.title, a.body, a.source_url, a.created_at, a.read_at, c.ticker from alert_events a left join companies c on c.id = a.company_id where a.user_id = $1 order by a.created_at desc limit $2",
      [userId, limit],
    ),
  );
}
