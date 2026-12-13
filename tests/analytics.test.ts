import { describe, it, expect } from "vitest";
import {
  descriptive, pearson, spearman, rank, correlationMatrix, ols, studentTCdf, tPValue, logGamma, incompleteBeta,
  outliers, project, cagr, evalFormula, oneWay, twoWay, linspace, quantileSorted, fCdf,
} from "@/lib/analytics/stats";
import { parseXlsx, colLetterToIndex, excelSerialToISO, toCsv } from "@/lib/analytics/xlsx";
import { quoteIdent, quoteLiteral, tableNameFor, buildFilterClause } from "@/lib/analytics/sql";
import JSZip from "jszip";

// Anscombe's quartet (Anscombe 1973)
const AX = [10, 8, 13, 9, 11, 14, 6, 4, 12, 7, 5];
const AX4 = [8, 8, 8, 8, 8, 8, 8, 19, 8, 8, 8];
const AY1 = [8.04, 6.95, 7.58, 8.81, 8.33, 9.96, 7.24, 4.26, 10.84, 4.82, 5.68];
const AY2 = [9.14, 8.14, 8.74, 8.77, 9.26, 8.1, 6.13, 3.1, 9.13, 7.26, 4.74];
const AY3 = [7.46, 6.77, 12.74, 7.11, 7.81, 8.84, 6.08, 5.39, 8.15, 6.42, 5.73];
const AY4 = [6.58, 5.76, 7.71, 8.84, 8.47, 7.04, 5.25, 12.5, 5.56, 7.91, 6.89];

describe("descriptive statistics", () => {
  it("matches hand-computed values", () => {
    const d = descriptive([2, 4, 4, 4, 5, 5, 7, 9]);
    expect(d.count).toBe(8);
    expect(d.missing).toBe(0);
    expect(d.mean).toBe(5);
    expect(d.median).toBe(4.5);
    expect(d.stdev).toBeCloseTo(Math.sqrt(32 / 7), 12); // 2.138089935…
    expect(d.min).toBe(2);
    expect(d.max).toBe(9);
    expect(d.q1).toBe(4); // R type 7
    expect(d.q3).toBe(5.5);
    expect(d.skewness).toBeCloseTo(0.8184875533567996, 10); // Excel SKEW
    expect(d.kurtosis).toBeCloseTo(0.940625, 10); // Excel KURT
  });
  it("keeps missing values out and counts them (never as 0)", () => {
    const d = descriptive([1, null, 3, NaN, undefined, Infinity]);
    expect(d.total).toBe(6);
    expect(d.count).toBe(2);
    expect(d.missing).toBe(4);
    expect(d.mean).toBe(2); // would be 0.67 if nulls were zeros
    expect(d.min).toBe(1);
  });
  it("handles degenerate inputs", () => {
    expect(descriptive([]).mean).toBeNull();
    const one = descriptive([7]);
    expect(one.mean).toBe(7);
    expect(one.stdev).toBeNull();
    expect(descriptive([3, 3, 3]).skewness).toBeNull();
  });
  it("is numerically stable for large offsets", () => {
    const d = descriptive([1e9 + 4, 1e9 + 7, 1e9 + 13, 1e9 + 16]);
    expect(d.variance).toBeCloseTo(30, 6);
  });
  it("quantile type 7", () => {
    expect(quantileSorted([1, 2, 3, 4], 0.25)).toBeCloseTo(1.75, 12);
    expect(quantileSorted([], 0.5)).toBeNull();
  });
});

describe("special functions", () => {
  it("logGamma", () => {
    expect(logGamma(5)).toBeCloseTo(Math.log(24), 12);
    expect(logGamma(0.5)).toBeCloseTo(Math.log(Math.sqrt(Math.PI)), 12);
  });
  it("incomplete beta symmetric case", () => {
    expect(incompleteBeta(0.5, 3, 3)).toBeCloseTo(0.5, 12);
    expect(incompleteBeta(0.3, 1, 1)).toBeCloseTo(0.3, 12);
  });
  it("Student t CDF against closed forms and tables", () => {
    expect(studentTCdf(1, 1)).toBeCloseTo(0.75, 10); // Cauchy
    expect(studentTCdf(1, 2)).toBeCloseTo(0.5 + 1 / (2 * Math.sqrt(3)), 10);
    expect(studentTCdf(0, 7)).toBeCloseTo(0.5, 12);
    expect(studentTCdf(2.228138852, 10)).toBeCloseTo(0.975, 6); // t table
    expect(studentTCdf(-2.570581836, 5)).toBeCloseTo(0.025, 6);
    expect(tPValue(1.959963985, 1e7)!).toBeCloseTo(0.05, 4); // → normal
  });
  it("F CDF", () => {
    expect(fCdf(4.964602744, 1, 10)).toBeCloseTo(0.95, 5); // F(1,10) 95 %
  });
});

describe("correlation", () => {
  it("Anscombe quartet: all four Pearson r ≈ 0.816", () => {
    for (const [x, y] of [[AX, AY1], [AX, AY2], [AX, AY3], [AX4, AY4]]) {
      const c = pearson(x, y);
      expect(c.n).toBe(11);
      expect(c.r!).toBeGreaterThan(0.8162);
      expect(c.r!).toBeLessThan(0.8166);
    }
  });
  it("average ranks for ties", () => {
    expect(rank([10, 20, 20, 30])).toEqual([1, 2.5, 2.5, 4]);
    expect(rank([3, 1, 3, 3])).toEqual([3, 1, 3, 3]);
  });
  it("Spearman with ties (hand-computed 8/√95)", () => {
    const c = spearman([1, 2, 3, 4, 5], [5, 6, 7, 8, 7]);
    expect(c.r!).toBeCloseTo(8 / Math.sqrt(95), 12);
  });
  it("Spearman is 1 for any monotone relation", () => {
    expect(spearman([1, 2, 3, 4, 5], [1, 8, 27, 64, 125]).r).toBeCloseTo(1, 12);
  });
  it("pairwise deletion and n per pair", () => {
    const c = pearson([1, 2, null, 4, 5], [2, 4, 6, null, 10]);
    expect(c.n).toBe(3);
    expect(c.r).toBeCloseTo(1, 12);
    const m = correlationMatrix([[1, 2, 3, null], [2, 4, 7, 8], [null, 1, 1, 1]], "pearson");
    expect(m.n[0][1]).toBe(3);
    expect(m.n[0][2]).toBe(2);
    expect(m.r[2][2]).toBeNull(); // constant column: undefined, not 1
    expect(m.r[1][2]).toBeNull();
    expect(m.r[0][0]).toBe(1);
  });
});

describe("OLS regression", () => {
  it("Anscombe I: y = 3.00 + 0.500 x, R² = 0.667", () => {
    const r = ols(AY1, [AX], ["x"]);
    expect(r.n).toBe(11);
    const [b0, b1] = r.coefficients;
    expect(b0.estimate).toBeCloseTo(3.0001, 4);
    expect(b1.estimate).toBeCloseTo(0.5001, 4);
    expect(b1.se!).toBeCloseTo(0.1179, 4);
    expect(b0.se!).toBeCloseTo(1.1247, 4);
    expect(b1.t!).toBeCloseTo(4.241, 3);
    expect(b1.p!).toBeCloseTo(0.00217, 5);
    expect(r.r2).toBeCloseTo(0.6665, 4);
    expect(r.adjR2!).toBeCloseTo(0.6295, 4);
    expect(r.sigma!).toBeCloseTo(1.2366, 4);
    expect(r.fStat!).toBeCloseTo(17.99, 2);
  });
  it("two regressors (cross-checked with numpy lstsq)", () => {
    const x1 = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const x2 = [2, 1, 4, 3, 6, 5, 8, 7, 10, 12];
    const y = [3.1, 4.9, 7.2, 8.8, 11.1, 13.2, 14.8, 17.1, 19.0, 21.5];
    const r = ols(y, [x1, x2], ["x1", "x2"]);
    const est = r.coefficients.map((c) => c.estimate);
    const se = r.coefficients.map((c) => c.se!);
    [0.9587473002159912, 1.9460907127429798, 0.07030237580993487].forEach((v, i) => expect(est[i]).toBeCloseTo(v, 9));
    [0.14224374853382216, 0.07180062600781494, 0.06173381380207617].forEach((v, i) => expect(se[i]).toBeCloseTo(v, 9));
    expect(r.r2).toBeCloseTo(0.9991146267300511, 10);
    expect(r.adjR2!).toBeCloseTo(0.9988616629386372, 10);
    expect(r.coefficients[1].vif!).toBeCloseTo(9.942764578833694, 8); // 1 / (1 − r²(x1, x2))
    expect(r.warnings.some((w) => w.includes("Multicolinéarité"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("Petit échantillon"))).toBe(true);
  });
  it("exact linear relation is recovered", () => {
    const x1 = [1, 2, 3, 4, 5, 6, 7], x2 = [3, 1, 4, 1, 5, 9, 2];
    const y = x1.map((v, i) => 1 + 2 * v - 3 * x2[i]);
    const r = ols(y, [x1, x2], ["a", "b"]);
    expect(r.coefficients.map((c) => c.estimate).map((v) => Math.round(v * 1e9) / 1e9)).toEqual([1, 2, -3]);
    expect(r.r2).toBeCloseTo(1, 12);
  });
  it("listwise deletion keeps row indices", () => {
    const r = ols([1, 2, null, 4, 5, 7], [[1, 2, 3, null, 5, 6]], ["x"]);
    expect(r.n).toBe(4);
    expect(r.dropped).toBe(2);
    expect(r.rows).toEqual([0, 1, 4, 5]);
  });
  it("rejects perfect collinearity and too few observations", () => {
    expect(() => ols([1, 2, 3, 4], [[1, 2, 3, 4], [2, 4, 6, 8]], ["a", "b"])).toThrow(/Colinéarité parfaite/);
    expect(() => ols([1, 2], [[1, 2]], ["a"])).toThrow(/insuffisantes/);
  });
});

describe("outliers", () => {
  const data = [10, 11, 9, 10, 12, 10, 11, 9, 10, 100, null];
  it("IQR (Tukey fences)", () => {
    const r = outliers(data, "iqr");
    expect(r.missing).toBe(1);
    expect(r.outliers.map((o) => o.index)).toEqual([9]);
    expect(r.bounds![0]).toBeCloseTo(8.5, 12); // Q1 = 10, Q3 = 11, IQR = 1
    expect(r.bounds![1]).toBeCloseTo(12.5, 12);
  });
  it("MAD (modified z > 3.5)", () => {
    const r = outliers(data, "mad");
    expect(r.outliers.map((o) => o.index)).toEqual([9]);
    expect(r.outliers[0].reason).toMatch(/z modifié/);
  });
  it("z-score with threshold", () => {
    const r = outliers(data, "zscore", 2.5);
    expect(r.outliers.map((o) => o.index)).toEqual([9]);
    expect(outliers(data, "zscore", 3).outliers.length).toBe(0); // masking effect at n = 10
  });
  it("MAD = 0 is reported, not silently zero", () => {
    const r = outliers([5, 5, 5, 5, 9], "mad");
    expect(r.outliers.length).toBe(0);
    expect(r.note).toMatch(/MAD nul/);
  });
});

describe("projection & sensitivity", () => {
  it("compounds per scenario, repeating the last rate", () => {
    const rows = project(100, 3, [{ name: "c", rates: [0.1] }, { name: "v", rates: [0.1, -0.5] }]);
    expect(rows.length).toBe(4);
    expect(rows[3].values[0]).toBeCloseTo(133.1, 10);
    expect(rows[3].values[1]).toBeCloseTo(27.5, 10);
  });
  it("CAGR", () => {
    expect(cagr(100, 133.1, 3)).toBeCloseTo(0.1, 12);
    expect(cagr(0, 10, 3)).toBeNull();
  });
  it("safe formulas only, invalid results become null", () => {
    expect(evalFormula("gordon", 100, 0.08, 0.02)).toBeCloseTo(1700, 9);
    expect(evalFormula("gordon", 100, 0.02, 0.03)).toBeNull(); // r ≤ g
    expect(evalFormula("div", 1, 0)).toBeNull();
    // @ts-expect-error unknown formula id must be rejected
    expect(() => evalFormula("process.exit()", 1, 2)).toThrow();
  });
  it("grids", () => {
    expect(linspace(0, 1, 5)).toEqual([0, 0.25, 0.5, 0.75, 1]);
    expect(oneWay("mul", "b", [1, 2], 10)).toEqual([{ input: 1, output: 10 }, { input: 2, output: 20 }]);
    expect(twoWay("add", [1, 2], [10, 20, 30])).toEqual([[11, 21, 31], [12, 22, 32]]);
  });
});

describe("SQL helpers", () => {
  it("quotes identifiers and literals", () => {
    expect(quoteIdent('a"b')).toBe('"a""b"');
    expect(quoteLiteral("l'été")).toBe("'l''été'");
  });
  it("derives unique table names", () => {
    expect(tableNameFor("Ventes 2024 (final).csv", [])).toBe("ventes_2024_final");
    expect(tableNameFor("2024.csv", [])).toBe("t_2024");
    expect(tableNameFor("a.csv", ["a"])).toBe("a_2");
  });
  it("builds filter clauses safely", () => {
    expect(buildFilterClause("prix", ">= 10", true)).toBe('"prix" >= 10');
    expect(buildFilterClause("prix", "null", true)).toBe('"prix" IS NULL');
    expect(buildFilterClause("nom", "o'b", false)).toBe(`CAST("nom" AS VARCHAR) ILIKE '%o''b%'`);
    expect(buildFilterClause("prix", "> 1; DROP TABLE x", true)).toBe(`CAST("prix" AS VARCHAR) ILIKE '%> 1; DROP TABLE x%'`);
  });
});

describe("XLSX parser", () => {
  it("helpers", () => {
    expect(colLetterToIndex("A")).toBe(0);
    expect(colLetterToIndex("Z")).toBe(25);
    expect(colLetterToIndex("AA")).toBe(26);
    expect(excelSerialToISO(45292, false)).toBe("2024-01-01");
    expect(excelSerialToISO(45292.5, true)).toBe("2024-01-01 12:00:00");
    expect(toCsv([["a", 'b"c', null], [1, "x,y", true]])).toBe('a,"b""c",\n1,"x,y",true\n');
  });
  it("parses a workbook with shared strings, numbers, blanks, booleans and dates", async () => {
    const zip = new JSZip();
    zip.file("xl/workbook.xml", `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Ventes &amp; co" sheetId="1" r:id="rId1"/><sheet name="Vide" sheetId="2" r:id="rId2"/></sheets></workbook>`);
    zip.file("xl/_rels/workbook.xml.rels", `<?xml version="1.0"?><Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>`);
    zip.file("xl/sharedStrings.xml", `<sst><si><t>Date</t></si><si><t>Montant</t></si><si><r><t>Pa</t></r><r><t xml:space="preserve">ris </t></r></si><si><t>Ok</t></si></sst>`);
    zip.file("xl/styles.xml", `<styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/></numFmts><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="10"/></cellXfs></styleSheet>`);
    zip.file("xl/worksheets/sheet1.xml", `<worksheet><sheetData>
      <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>3</v></c><c r="D1" t="inlineStr"><is><t>Ville</t></is></c></row>
      <row r="2"><c r="A2" s="1"><v>45292</v></c><c r="B2"><v>12.5</v></c><c r="C2" t="b"><v>1</v></c><c r="D2" t="s"><v>2</v></c></row>
      <row r="4"><c r="A4" s="1"><v>45293</v></c><c r="C4" t="b"><v>0</v></c><c r="D4" t="e"><v>#DIV/0!</v></c></row>
      <row r="5"><c r="B5" t="str"><f>A1</f><v>1E3</v></c></row>
    </sheetData></worksheet>`);
    zip.file("xl/worksheets/sheet2.xml", `<worksheet><sheetData/></worksheet>`);
    const buf = await zip.generateAsync({ type: "uint8array" });
    const res = await parseXlsx(buf, { maxRowsPerSheet: 1000 });
    expect(res.sheets.length).toBe(2);
    const s = res.sheets[0];
    expect(s.name).toBe("Ventes & co");
    expect(s.header).toEqual(["Date", "Montant", "Ok", "Ville"]);
    // row 3 is entirely empty in the sheet: kept out, but row numbers keep pointing at the source
    expect(s.rowNumbers).toEqual([2, 4, 5]);
    expect(s.rows[0]).toEqual(["2024-01-01", 12.5, true, "Paris "]);
    expect(s.rows[1]).toEqual(["2024-01-02", null, false, null]); // blank stays null, error → null + counted
    expect(s.rows[2]).toEqual([null, "1E3", null, null]);
    expect(s.errors).toBe(1);
    expect(s.formulas).toBe(1);
    expect(res.sheets[1].rows.length).toBe(0);
  });
  it("truncates and reports beyond the row limit", async () => {
    const zip = new JSZip();
    zip.file("xl/workbook.xml", `<workbook><sheets><sheet name="S" r:id="rId1"/></sheets></workbook>`);
    zip.file("xl/_rels/workbook.xml.rels", `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`);
    const rows = Array.from({ length: 12 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i}</v></c></row>`).join("");
    zip.file("xl/worksheets/sheet1.xml", `<worksheet><sheetData>${rows}</sheetData></worksheet>`);
    const res = await parseXlsx(await zip.generateAsync({ type: "uint8array" }), { maxRowsPerSheet: 5 });
    expect(res.sheets[0].rows.length).toBe(5);
    expect(res.sheets[0].truncatedRows).toBe(7);
    expect(res.sheets[0].header).toEqual(["A"]); // numeric first row is data, not a header
    expect(res.sheets[0].rowNumbers[0]).toBe(1);
  });
});
