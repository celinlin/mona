import ExcelJS from "exceljs";
import { getCompany, seriesFor, type Granularity } from "@/lib/server/fundamentals/service";
import { CONCEPTS } from "@/lib/server/fundamentals/concepts";
import { DERIVED } from "@/lib/server/fundamentals/metrics";
import { toCsv } from "@/lib/format";

// Only SEC-derived data (public domain) is exportable. Licensed market data is never exported.
export async function GET(req: Request) {
    const sp = new URL(req.url).searchParams;
  const c = await getCompany(sp.get("ticker") ?? "");
  if (!c) return new Response("Société inconnue", { status: 404 });
  const g = (["annual", "quarterly", "ttm"].includes(sp.get("g") ?? "") ? sp.get("g") : "annual") as Granularity;
  const s = await seriesFor(c, g);
  const rows: (string | number | null)[][] = [["ticker", "metrique", "libelle", "periode", "fin_de_periode", "valeur", "unite", "nature", "concept_ou_formule", "formulaire", "accession", "depose_le", "revision_valeur_initiale", "source_url"]];
  const defs = [...CONCEPTS.map((d) => ({ key: d.key, label: d.label, unit: d.unit === "currency" ? c.reporting_currency : d.unit })), ...DERIVED.map((d) => ({ key: d.key, label: d.label, unit: d.kind === "currency" ? c.reporting_currency : d.kind }))];
  for (const d of defs) {
    for (const p of s[d.key] ?? []) {
      const pr = p.provenance;
      rows.push([
        c.ticker, d.key, d.label, p.period, p.periodEnd, p.value, d.unit ?? "",
        pr?.kind ?? "", pr?.kind === "reported" ? pr.concept : pr?.formula ?? "",
        pr?.kind === "reported" ? pr.form : "", pr?.kind === "reported" ? pr.accession : "", pr?.kind === "reported" ? pr.filed : "",
        pr?.kind === "reported" ? pr.revision?.originalValue ?? "" : "", pr?.kind === "reported" ? pr.url : "",
      ]);
    }
  }
  const name = `mona_${c.ticker}_${g}_${new Date().toISOString().slice(0, 10)}`;
  if (sp.get("format") === "xlsx") {
    const wb = new ExcelJS.Workbook();
    wb.creator = "mona.";
    const ws = wb.addWorksheet("Données");
    ws.addRows(rows);
    ws.getRow(1).font = { bold: true };
    ws.views = [{ state: "frozen", ySplit: 1, xSplit: 4 }];
    const info = wb.addWorksheet("Source");
    info.addRows([["Source", "SEC EDGAR XBRL companyfacts (domaine public)"], ["Société", `${c.name} (CIK ${c.cik})`], ["Récupéré le", c.facts_retrieved_at ?? ""], ["Nature", "reported = publié ; derived = dérivé (ex. Q4) ; calculated = calculé par mona."]]);
    const buf = await wb.xlsx.writeBuffer();
    return new Response(buf as ArrayBuffer, { headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="${name}.xlsx"` } });
  }
  return new Response("﻿" + toCsv(rows), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}.csv"` } });
}
