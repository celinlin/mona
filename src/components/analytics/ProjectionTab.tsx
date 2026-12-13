"use client";
import { useMemo, useState } from "react";
import { SeriesChart, Legend } from "@/components/charts";
import { project, cagr, FORMULAS, evalFormula, linspace, oneWay, twoWay, type FormulaId, type Scenario } from "@/lib/analytics/stats";
import { runQuery } from "@/lib/analytics/duckdb";
import { quoteIdent, ROW_COL } from "@/lib/analytics/sql";
import { cleanDuckError, sourceRef } from "@/lib/analytics/importer";
import type { Dataset } from "@/lib/analytics/types";
import { divergingColor } from "./CorrelationTab";
import { ColumnSelect, Field, Notice, SourceLine, btn, fmtNum, input } from "./controls";

/** "5" → [0.05] ; "5; 4,5; 3" → [0.05, 0.045, 0.03]. Returns null on any invalid token. */
export function parseRates(s: string): number[] | null {
  const parts = s.split(";").map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return null;
  const out: number[] = [];
  for (const p of parts) {
    const v = Number(p.replace("%", "").replace(",", ".").trim());
    if (!Number.isFinite(v) || v <= -100 || v > 1000) return null;
    out.push(v / 100);
  }
  return out;
}
const parseNum = (s: string) => {
  const v = Number(s.replace(/\s/g, "").replace(",", "."));
  return s.trim() && Number.isFinite(v) ? v : null;
};

type ScenarioInput = { key: string; name: string; rates: string; on: boolean };

export function ProjectionTab({ ds }: { ds: Dataset | null }) {
  return (
    <div className="flex flex-col gap-10 min-w-0">
      <ProjectionBlock ds={ds} />
      <SensitivityBlock />
    </div>
  );
}

function ProjectionBlock({ ds }: { ds: Dataset | null }) {
  const [base, setBase] = useState("100");
  const [baseSrc, setBaseSrc] = useState<string | null>(null);
  const [horizon, setHorizon] = useState("5");
  const [startYear, setStartYear] = useState(String(new Date().getFullYear()));
  const [unit, setUnit] = useState("");
  const [sc, setSc] = useState<ScenarioInput[]>([
    { key: "prudent", name: "Prudent", rates: "2", on: true },
    { key: "central", name: "Central", rates: "5", on: true },
    { key: "optimiste", name: "Optimiste", rates: "8", on: true },
    { key: "custom", name: "Personnalisé", rates: "12; 9; 6; 4; 3", on: false },
  ]);
  const [col, setCol] = useState("");
  const [agg, setAgg] = useState<"last" | "avg" | "sum" | "median">("last");
  const [pullErr, setPullErr] = useState<string | null>(null);

  const pull = async () => {
    if (!ds || !col) return;
    setPullErr(null);
    try {
      const c = quoteIdent(col);
      const t = quoteIdent(ds.table);
      if (agg === "last") {
        const r = await runQuery(`SELECT ${quoteIdent(ROW_COL)}, TRY_CAST(${c} AS DOUBLE) FROM ${t} WHERE ${c} IS NOT NULL ORDER BY ${quoteIdent(ROW_COL)} DESC LIMIT 1`, 1);
        const [row, v] = r.rows[0] ?? [];
        if (typeof v !== "number") throw new Error("Aucune valeur numérique dans cette colonne.");
        setBase(String(v));
        setBaseSrc(`dernière valeur non nulle : ${sourceRef(ds, row as number, col)}`);
      } else {
        const fn = agg === "avg" ? "avg" : agg === "sum" ? "sum" : "median";
        const r = await runQuery(`SELECT ${fn}(TRY_CAST(${c} AS DOUBLE)), count(${c}), count(*) FROM ${t}`, 1);
        const [v, n, total] = r.rows[0] ?? [];
        if (typeof v !== "number") throw new Error("Aucune valeur numérique dans cette colonne.");
        setBase(String(v));
        setBaseSrc(`${agg === "avg" ? "moyenne" : agg === "sum" ? "somme" : "médiane"} de ${sourceRef(ds, null, col)} sur ${n} valeur(s) non nulle(s) (${Number(total) - Number(n)} manquante(s) exclue(s))`);
      }
    } catch (e) {
      setPullErr(cleanDuckError(e));
    }
  };

  const b = parseNum(base);
  const h = Math.max(1, Math.min(50, Math.floor(parseNum(horizon) ?? 5)));
  const y0 = parseNum(startYear);
  const active = sc.filter((s) => s.on);
  const parsed = active.map((s) => ({ s, rates: parseRates(s.rates) }));
  const invalid = parsed.filter((p) => !p.rates).map((p) => p.s.name);
  const scenarios: Scenario[] = parsed.filter((p) => p.rates).map((p) => ({ name: p.s.name, rates: p.rates! }));
  const rows = useMemo(() => (b != null && scenarios.length ? project(b, h, scenarios) : []), [b, h, JSON.stringify(scenarios)]); // eslint-disable-line react-hooks/exhaustive-deps
  const labels = rows.map((r) => (y0 != null ? String(Math.round(y0) + r.period) : `T+${r.period}`));
  const u = unit.trim() ? ` ${unit.trim()}` : "";

  return (
    <section className="flex flex-col gap-4 min-w-0">
      <div className="border-b border-line pb-2">
        <h3 className="display text-[22px]">Projection fondée sur des hypothèses</h3>
        <p className="text-[12.5px] text-ink-2 mt-1 max-w-3xl">Calcul mécanique V<sub>t</sub> = V<sub>t−1</sub> × (1 + g<sub>t</sub>) à partir des taux que vous saisissez. Ce n’est ni une prévision ni une recommandation : le résultat ne vaut que ce que valent les hypothèses.</p>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Field label="Valeur de départ"><input className={`${input} num`} inputMode="decimal" value={base} onChange={(e) => { setBase(e.target.value); setBaseSrc(null); }} /></Field>
        <Field label="Horizon (années)"><input className={`${input} num`} inputMode="numeric" value={horizon} onChange={(e) => setHorizon(e.target.value)} /></Field>
        <Field label="Année de départ"><input className={`${input} num`} inputMode="numeric" value={startYear} onChange={(e) => setStartYear(e.target.value)} /></Field>
        <Field label="Unité (libellé)"><input className={input} value={unit} placeholder="ex. M€" onChange={(e) => setUnit(e.target.value)} /></Field>
      </div>
      {ds && ds.columns.some((c) => c.numeric) && (
        <div className="flex flex-wrap items-end gap-2 text-[12.5px]">
          <Field label={`Reprendre depuis ${ds.table}`}><ColumnSelect columns={ds.columns} value={col} onChange={setCol} placeholder="Colonne…" /></Field>
          <select className={input} value={agg} onChange={(e) => setAgg(e.target.value as typeof agg)} aria-label="Agrégation">
            <option value="last">dernière valeur</option><option value="avg">moyenne</option><option value="median">médiane</option><option value="sum">somme</option>
          </select>
          <button className={btn} onClick={pull} disabled={!col}>Utiliser comme base</button>
        </div>
      )}
      {pullErr && <Notice tone="error">{pullErr}</Notice>}
      {baseSrc && <SourceLine>Valeur de départ = {baseSrc}.</SourceLine>}

      <div className="flex flex-col gap-2">
        <div className="text-[11.5px] font-medium text-ink-2 uppercase tracking-wide">Scénarios — croissance annuelle en %</div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {sc.map((s, i) => (
            <div key={s.key} className={`flex items-center gap-2 border border-line rounded-md px-2 py-1.5 bg-surface ${s.on ? "" : "opacity-60"}`}>
              <input type="checkbox" checked={s.on} onChange={() => setSc((v) => v.map((x, j) => (j === i ? { ...x, on: !x.on } : x)))} aria-label={`Activer ${s.name}`} />
              {s.key === "custom" ? <input className={`${input} w-28`} value={s.name} onChange={(e) => setSc((v) => v.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} aria-label="Nom du scénario" /> : <span className="w-28 text-[12.5px] font-medium">{s.name}</span>}
              <input className={`${input} flex-1 num ${s.on && !parseRates(s.rates) ? "border-down" : ""}`} value={s.rates} onChange={(e) => setSc((v) => v.map((x, j) => (j === i ? { ...x, rates: e.target.value } : x)))} aria-label={`Taux ${s.name}`} />
            </div>
          ))}
        </div>
        <div className="text-[11.5px] text-ink-3">Un taux unique s’applique chaque année ; une liste séparée par « ; » (ex. <span className="num">12; 9; 6</span>) donne un taux par année, le dernier étant prolongé. Décimales avec virgule ou point.</div>
      </div>
      {b == null && <Notice tone="error">Valeur de départ invalide.</Notice>}
      {invalid.length > 0 && <Notice tone="error">Taux invalides pour : {invalid.join(", ")}.</Notice>}
      {rows.length > 0 && (
        <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] gap-4 min-w-0">
          <div className="border border-line rounded-md bg-surface p-3 min-w-0">
            <div className="flex items-baseline justify-between gap-2 mb-2 flex-wrap">
              <div className="text-[12px] font-medium text-ink-2">Projection fondée sur des hypothèses{u && ` (${u.trim()})`}</div>
              <Legend series={scenarios} />
            </div>
            <SeriesChart labels={labels} series={scenarios.map((s, j) => ({ key: `s${j}`, name: s.name, values: rows.map((r) => r.values[j]), type: "line" as const }))} kind="number" height={260} />
          </div>
          <div className="overflow-x-auto scroll-thin border border-line rounded-md bg-surface">
            <table className="text-[12.5px] min-w-full">
              <thead className="bg-surface-2">
                <tr>
                  <th className="sticky left-0 bg-surface-2 text-left font-medium px-3 py-2 border-r border-line">Période</th>
                  {scenarios.map((s) => <th key={s.name} className="text-right font-medium px-3 py-2 whitespace-nowrap">{s.name}</th>)}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={r.period} className="border-t border-line">
                    <td className="sticky left-0 bg-surface px-3 py-1.5 border-r border-line num">{labels[i]}{r.period === 0 ? " (base)" : ""}</td>
                    {r.values.map((v, j) => <td key={j} className="text-right px-3 py-1.5 num whitespace-nowrap">{fmtNum(v, 2)}{u}</td>)}
                  </tr>
                ))}
                <tr className="border-t-2 border-line-strong bg-surface-2">
                  <td className="sticky left-0 bg-surface-2 px-3 py-1.5 border-r border-line text-ink-2">TCAM</td>
                  {scenarios.map((s, j) => {
                    const g = cagr(rows[0].values[j] ?? NaN, rows[rows.length - 1].values[j] ?? NaN, h);
                    return <td key={s.name} className="text-right px-3 py-1.5 num text-ink-2">{g == null ? "—" : `${(g * 100).toLocaleString("fr-FR", { maximumFractionDigits: 2 })} %`}</td>;
                  })}
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}

type VarInput = { name: string; base: string; min: string; max: string; steps: string };

function SensitivityBlock() {
  const [fid, setFid] = useState<FormulaId>("gordon");
  const [k, setK] = useState("0,02");
  const [A, setA] = useState<VarInput>({ name: "Flux de trésorerie", base: "100", min: "80", max: "120", steps: "5" });
  const [B, setB] = useState<VarInput>({ name: "Taux d’actualisation", base: "0,08", min: "0,06", max: "0,10", steps: "5" });
  const [mode, setMode] = useState<"one" | "two">("two");
  const f = FORMULAS[fid];
  const kv = f.needsK ? parseNum(k) : 0;

  const parseVar = (v: VarInput) => {
    const base = parseNum(v.base), min = parseNum(v.min), max = parseNum(v.max), steps = parseNum(v.steps);
    if (base == null || min == null || max == null || steps == null || steps < 2 || steps > (mode === "two" ? 15 : 21) || min >= max) return null;
    return { base, values: linspace(min, max, steps) };
  };
  const a = parseVar(A), bb = parseVar(B);
  const ok = a && bb && kv != null;
  const baseOut = ok ? evalFormula(fid, a.base, bb.base, kv!) : null;
  const grid = ok && mode === "two" ? twoWay(fid, a.values, bb.values, kv!) : null;
  const maxDev = grid && baseOut != null ? Math.max(1e-12, ...grid.flat().filter((v): v is number => v != null).map((v) => Math.abs(v - baseOut))) : 1;
  const pct = (v: number | null) => (v == null || baseOut == null || baseOut === 0 ? null : (v - baseOut) / Math.abs(baseOut));

  const VarEditor = ({ v, set, letter }: { v: VarInput; set: (x: VarInput) => void; letter: string }) => (
    <div className="border border-line rounded-md bg-surface p-3 flex flex-col gap-2 min-w-0">
      <div className="flex items-center gap-2"><span className="num text-[12px] font-semibold text-accent">{letter}</span><input className={`${input} flex-1`} value={v.name} onChange={(e) => set({ ...v, name: e.target.value })} aria-label={`Nom de ${letter}`} /></div>
      <div className="grid grid-cols-4 gap-2">
        <Field label="Base"><input className={`${input} num`} inputMode="decimal" value={v.base} onChange={(e) => set({ ...v, base: e.target.value })} /></Field>
        <Field label="Min"><input className={`${input} num`} inputMode="decimal" value={v.min} onChange={(e) => set({ ...v, min: e.target.value })} /></Field>
        <Field label="Max"><input className={`${input} num`} inputMode="decimal" value={v.max} onChange={(e) => set({ ...v, max: e.target.value })} /></Field>
        <Field label="Pas"><input className={`${input} num`} inputMode="numeric" value={v.steps} onChange={(e) => set({ ...v, steps: e.target.value })} /></Field>
      </div>
    </div>
  );

  return (
    <section className="flex flex-col gap-4 min-w-0">
      <div className="border-b border-line pb-2">
        <h3 className="display text-[22px]">Sensibilité</h3>
        <p className="text-[12.5px] text-ink-2 mt-1 max-w-3xl">Formule à deux variables choisie dans une liste fermée (aucun code arbitraire n’est évalué). Les résultats non définis (division par zéro, taux ≤ croissance…) sont affichés « — ».</p>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Formule">
          <select className={input} value={fid} onChange={(e) => setFid(e.target.value as FormulaId)}>
            {(Object.keys(FORMULAS) as FormulaId[]).map((id) => <option key={id} value={id}>{FORMULAS[id].label}</option>)}
          </select>
        </Field>
        {f.needsK && <Field label="Constante k"><input className={`${input} w-24 num`} inputMode="decimal" value={k} onChange={(e) => setK(e.target.value)} /></Field>}
        <Field label="Analyse">
          <div className="inline-flex border border-line rounded-md overflow-hidden text-[12.5px]">
            {(["one", "two"] as const).map((m) => <button key={m} onClick={() => setMode(m)} aria-pressed={mode === m} className={`h-8 px-3 ${mode === m ? "bg-ink text-bg" : "bg-surface hover:bg-surface-2"}`}>{m === "one" ? "Une variable" : "Deux variables"}</button>)}
          </div>
        </Field>
      </div>
      {fid === "gordon" && <div className="text-[11.5px] text-ink-3">Gordon-Shapiro : A = flux de l’année en cours, B = taux d’actualisation, k = croissance perpétuelle (décimales : 0,08 = 8 %).</div>}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        {VarEditor({ v: A, set: setA, letter: "A" })}
        {VarEditor({ v: B, set: setB, letter: "B" })}
      </div>
      {!ok && <Notice tone="error">Paramètres invalides : bornes min &lt; max, pas entre 2 et {mode === "two" ? 15 : 21}, valeurs numériques{f.needsK ? ", constante k" : ""}.</Notice>}
      {ok && (
        <div className="text-[12.5px] text-ink-2">Cas de base : {FORMULAS[fid].label.replace(/A/g, fmtNum(a.base)).replace(/B/g, fmtNum(bb.base)).replace(/k/g, fmtNum(kv))} = <strong className="num text-ink">{fmtNum(baseOut)}</strong></div>
      )}
      {ok && mode === "one" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {([["a", A, a, bb.base], ["b", B, bb, a.base]] as const).map(([which, meta, v, fixed]) => (
            <div key={which} className="overflow-x-auto scroll-thin border border-line rounded-md bg-surface">
              <table className="text-[12.5px] min-w-full">
                <thead className="bg-surface-2"><tr><th className="text-left font-medium px-3 py-2">{meta.name} ({which.toUpperCase()})</th><th className="text-right font-medium px-3 py-2">Résultat</th><th className="text-right font-medium px-3 py-2">Δ vs base</th></tr></thead>
                <tbody>
                  {oneWay(fid, which, v.values, fixed, kv!).map((r) => {
                    const d = pct(r.output);
                    return (
                      <tr key={r.input} className={`border-t border-line ${Math.abs(r.input - v.base) < 1e-12 ? "bg-accent-soft" : ""}`}>
                        <td className="px-3 py-1.5 num">{fmtNum(r.input)}</td>
                        <td className="px-3 py-1.5 num text-right">{fmtNum(r.output)}</td>
                        <td className={`px-3 py-1.5 num text-right ${d == null ? "text-ink-3" : d < 0 ? "text-down" : d > 0 ? "text-up" : "text-ink-2"}`}>{d == null ? "—" : `${d > 0 ? "+" : ""}${(d * 100).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} %`}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <div className="text-[11px] text-ink-3 px-3 py-1.5 border-t border-line">{which === "a" ? B.name : A.name} fixé à {fmtNum(fixed)}</div>
            </div>
          ))}
        </div>
      )}
      {ok && grid && (
        <div className="min-w-0">
          <div className="overflow-x-auto scroll-thin border border-line rounded-md bg-surface">
            <table className="text-[12.5px] border-separate border-spacing-0">
              <thead>
                <tr>
                  <th className="sticky left-0 z-10 bg-surface-2 px-3 py-2 text-left font-medium border-b border-r border-line min-w-[150px]"><span className="text-ink-3">A ↓ · B →</span></th>
                  {bb.values.map((v) => <th key={v} className={`px-3 py-2 text-right font-medium num border-b border-line whitespace-nowrap ${Math.abs(v - bb.base) < 1e-12 ? "text-accent" : "bg-surface-2"}`}>{fmtNum(v)}</th>)}
                </tr>
              </thead>
              <tbody>
                {a.values.map((av, i) => (
                  <tr key={av}>
                    <th className={`sticky left-0 z-10 bg-surface-2 px-3 py-1.5 text-left num font-medium border-r border-line ${Math.abs(av - a.base) < 1e-12 ? "text-accent" : ""}`}>{fmtNum(av)}</th>
                    {grid[i].map((v, j) => {
                      const isBase = Math.abs(av - a.base) < 1e-12 && Math.abs(bb.values[j] - bb.base) < 1e-12;
                      const c = divergingColor(v == null || baseOut == null ? null : (v - baseOut) / maxDev * 0.7);
                      return <td key={j} className={`px-3 py-1.5 text-right num whitespace-nowrap ${isBase ? "outline outline-2 -outline-offset-2 outline-ink font-semibold" : ""}`} style={{ background: c.bg, color: c.fg }}>{fmtNum(v)}</td>;
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="text-[11.5px] text-ink-3 mt-1.5">Lignes : {A.name} (A) · colonnes : {B.name} (B). Bleu : au-dessus du cas de base, rouge : en dessous ; case encadrée : cas de base (si présent dans la grille).</div>
        </div>
      )}
    </section>
  );
}
