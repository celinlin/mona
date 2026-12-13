/**
 * Deterministic, dependency-free statistics for the Analytics workspace.
 *
 * Conventions
 *  - Inputs are arrays of `number | null`. `null`, `undefined`, NaN and ±Infinity are
 *    MISSING: they are excluded and counted, never replaced by 0.
 *  - Sample statistics (n − 1) unless stated otherwise.
 *  - Quantiles use the linear interpolation of R type 7 / Excel QUARTILE.INC.
 *  - Every result that drops rows reports which input indices were used, so the UI
 *    can link back to the source row.
 */

export type Num = number | null | undefined;

export const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/* ───────────────────────── basics ───────────────────────── */

export function finite(values: readonly Num[]): { vals: number[]; idx: number[]; missing: number } {
  const vals: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (isNum(v)) { vals.push(v); idx.push(i); }
  }
  return { vals, idx, missing: values.length - vals.length };
}

/** Neumaier-compensated sum (stable for large n / mixed magnitudes). */
export function sum(xs: readonly number[]): number {
  let s = 0, c = 0;
  for (const x of xs) {
    const t = s + x;
    c += Math.abs(s) >= Math.abs(x) ? (s - t) + x : (x - t) + s;
    s = t;
  }
  return s + c;
}

export function mean(xs: readonly number[]): number | null {
  return xs.length ? sum(xs) / xs.length : null;
}

/** Quantile of an ascending-sorted array, R type 7 (linear interpolation). */
export function quantileSorted(sorted: readonly number[], p: number): number | null {
  const n = sorted.length;
  if (!n) return null;
  if (p <= 0) return sorted[0];
  if (p >= 1) return sorted[n - 1];
  const h = (n - 1) * p;
  const lo = Math.floor(h);
  const hi = Math.min(lo + 1, n - 1);
  return sorted[lo] + (h - lo) * (sorted[hi] - sorted[lo]);
}

export function median(xs: readonly number[]): number | null {
  return quantileSorted([...xs].sort((a, b) => a - b), 0.5);
}

/* ───────────────────────── descriptive ───────────────────────── */

export type Descriptive = {
  /** total values received (including missing) */
  total: number;
  /** usable numeric values */
  count: number;
  /** null / NaN / infinite values excluded */
  missing: number;
  mean: number | null;
  median: number | null;
  /** sample standard deviation (n − 1) */
  stdev: number | null;
  variance: number | null;
  min: number | null;
  max: number | null;
  q1: number | null;
  q3: number | null;
  iqr: number | null;
  /** adjusted Fisher–Pearson skewness G1 (Excel SKEW); needs n ≥ 3 and stdev > 0 */
  skewness: number | null;
  /** excess kurtosis G2 (Excel KURT); needs n ≥ 4 and stdev > 0 */
  kurtosis: number | null;
  sum: number | null;
};

export function descriptive(values: readonly Num[]): Descriptive {
  const { vals, missing } = finite(values);
  const n = vals.length;
  const out: Descriptive = { total: values.length, count: n, missing, mean: null, median: null, stdev: null, variance: null, min: null, max: null, q1: null, q3: null, iqr: null, skewness: null, kurtosis: null, sum: null };
  if (!n) return out;
  const sorted = [...vals].sort((a, b) => a - b);
  const m = sum(vals) / n;
  // two-pass central moments (numerically stable)
  let m2 = 0, m3 = 0, m4 = 0, corr = 0;
  for (const x of vals) {
    const d = x - m;
    corr += d;
    const d2 = d * d;
    m2 += d2; m3 += d2 * d; m4 += d2 * d2;
  }
  m2 -= (corr * corr) / n; // compensation term of the corrected two-pass algorithm
  if (m2 < 0) m2 = 0;
  out.sum = sum(vals);
  out.mean = m;
  out.min = sorted[0];
  out.max = sorted[n - 1];
  out.median = quantileSorted(sorted, 0.5);
  out.q1 = quantileSorted(sorted, 0.25);
  out.q3 = quantileSorted(sorted, 0.75);
  out.iqr = out.q3! - out.q1!;
  if (n >= 2) {
    out.variance = m2 / (n - 1);
    out.stdev = Math.sqrt(out.variance);
  }
  const s = out.stdev;
  if (s && s > 0 && n >= 3) {
    out.skewness = (n / ((n - 1) * (n - 2))) * (m3 / Math.pow(s, 3));
  }
  if (s && s > 0 && n >= 4) {
    const s4 = Math.pow(s, 4);
    out.kurtosis = ((n * (n + 1)) / ((n - 1) * (n - 2) * (n - 3))) * (m4 / s4) - (3 * (n - 1) * (n - 1)) / ((n - 2) * (n - 3));
  }
  return out;
}

/* ───────────────────────── special functions ───────────────────────── */

/** ln Γ(x), Lanczos approximation (g = 7, n = 9), |rel err| < 1e-13 for x > 0. */
export function logGamma(x: number): number {
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * x))) - logGamma(1 - x);
  x -= 1;
  let a = c[0];
  const t = x + 7.5;
  for (let i = 1; i < 9; i++) a += c[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

/** Continued fraction for the incomplete beta (modified Lentz). */
function betacf(a: number, b: number, x: number): number {
  const MAXIT = 300, EPS = 3e-16, FPMIN = 1e-300;
  const qab = a + b, qap = a + 1, qam = a - 1;
  let c = 1, d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= MAXIT; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d; h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}

/** Regularized incomplete beta I_x(a, b). */
export function incompleteBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const lbt = logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x);
  const bt = Math.exp(lbt);
  return x < (a + 1) / (a + b + 2) ? (bt * betacf(a, b, x)) / a : 1 - (bt * betacf(b, a, 1 - x)) / b;
}

/** Student t cumulative distribution P(T ≤ t) with `df` degrees of freedom. */
export function studentTCdf(t: number, df: number): number {
  if (!Number.isFinite(t)) return t > 0 ? 1 : 0;
  if (!(df > 0)) return NaN;
  const x = df / (df + t * t);
  const tail = 0.5 * incompleteBeta(x, df / 2, 0.5);
  return t >= 0 ? 1 - tail : tail;
}

/** Two-sided p-value for a t statistic. */
export function tPValue(t: number, df: number): number | null {
  if (!Number.isFinite(t) || !(df > 0)) return Number.isFinite(t) ? null : 0;
  const p = incompleteBeta(df / (df + t * t), df / 2, 0.5);
  return Math.min(1, Math.max(0, p));
}

/* ───────────────────────── correlation ───────────────────────── */

/** Indices where both x and y are usable numbers (pairwise deletion). */
export function pairIndices(x: readonly Num[], y: readonly Num[]): number[] {
  const n = Math.min(x.length, y.length);
  const idx: number[] = [];
  for (let i = 0; i < n; i++) if (isNum(x[i]) && isNum(y[i])) idx.push(i);
  return idx;
}

function pearsonRaw(x: readonly number[], y: readonly number[]): number | null {
  const n = x.length;
  if (n < 2) return null;
  const mx = sum(x) / n, my = sum(y) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i] - mx, dy = y[i] - my;
    sxy += dx * dy; sxx += dx * dx; syy += dy * dy;
  }
  if (sxx === 0 || syy === 0) return null; // constant series: undefined
  const r = sxy / Math.sqrt(sxx * syy);
  return Math.max(-1, Math.min(1, r));
}

/** Average ranks (1-based); ties receive the mean of the ranks they span. */
export function rank(values: readonly number[]): number[] {
  const order = values.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const ranks = new Array<number>(values.length);
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && order[j + 1][0] === order[i][0]) j++;
    const r = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[order[k][1]] = r;
    i = j + 1;
  }
  return ranks;
}

export type Corr = { r: number | null; n: number; p: number | null };

function corrP(r: number | null, n: number): number | null {
  if (r == null || n < 3) return null;
  if (Math.abs(r) >= 1) return 0;
  const t = (r * Math.sqrt(n - 2)) / Math.sqrt(1 - r * r);
  return tPValue(t, n - 2);
}

export function pearson(x: readonly Num[], y: readonly Num[]): Corr {
  const idx = pairIndices(x, y);
  const xs = idx.map((i) => x[i] as number), ys = idx.map((i) => y[i] as number);
  const r = pearsonRaw(xs, ys);
  return { r, n: idx.length, p: corrP(r, idx.length) };
}

/** Spearman rho = Pearson on average ranks (correct with ties). p via t approximation. */
export function spearman(x: readonly Num[], y: readonly Num[]): Corr {
  const idx = pairIndices(x, y);
  const rx = rank(idx.map((i) => x[i] as number)), ry = rank(idx.map((i) => y[i] as number));
  const r = pearsonRaw(rx, ry);
  return { r, n: idx.length, p: corrP(r, idx.length) };
}

export type CorrMatrix = { r: (number | null)[][]; n: number[][]; p: (number | null)[][] };

export function correlationMatrix(cols: readonly (readonly Num[])[], method: "pearson" | "spearman"): CorrMatrix {
  const k = cols.length;
  const f = method === "pearson" ? pearson : spearman;
  const r: (number | null)[][] = Array.from({ length: k }, () => new Array(k).fill(null));
  const n: number[][] = Array.from({ length: k }, () => new Array(k).fill(0));
  const p: (number | null)[][] = Array.from({ length: k }, () => new Array(k).fill(null));
  for (let i = 0; i < k; i++) {
    for (let j = i; j < k; j++) {
      const c = f(cols[i], cols[j]);
      r[i][j] = r[j][i] = i === j && c.n >= 2 && c.r != null ? 1 : c.r;
      n[i][j] = n[j][i] = c.n;
      p[i][j] = p[j][i] = i === j ? null : c.p;
    }
  }
  return { r, n, p };
}

/* ───────────────────────── OLS regression ───────────────────────── */

export type OlsCoef = { name: string; estimate: number; se: number | null; t: number | null; p: number | null; vif: number | null };

export type OlsResult = {
  n: number;
  /** rows dropped because y or one of the x was missing */
  dropped: number;
  /** number of parameters including the intercept */
  k: number;
  df: number;
  coefficients: OlsCoef[];
  r2: number;
  adjR2: number | null;
  /** residual standard error */
  sigma: number | null;
  fStat: number | null;
  fP: number | null;
  fitted: number[];
  residuals: number[];
  /** input row indices actually used, aligned with fitted/residuals */
  rows: number[];
  warnings: string[];
};

/**
 * Householder QR of a column-major n×p matrix (columns copied).
 * Returns R (p×p upper, row-major) and Qᵀy, plus rank-deficiency info.
 */
function householderQR(cols: number[][], y: number[]): { R: number[][]; qty: number[]; rankDeficient: number[] } {
  const p = cols.length;
  const n = y.length;
  const A = cols.map((c) => c.slice());
  const b = y.slice();
  const colNorm0 = A.map((c) => Math.sqrt(c.reduce((s, v) => s + v * v, 0)));
  const rankDeficient: number[] = [];
  for (let j = 0; j < p; j++) {
    let norm = 0;
    for (let i = j; i < n; i++) norm += A[j][i] * A[j][i];
    norm = Math.sqrt(norm);
    // tolerance relative to the original column norm
    if (norm <= 1e-10 * Math.max(colNorm0[j], 1e-300)) { rankDeficient.push(j); continue; }
    const alpha = A[j][j] > 0 ? -norm : norm;
    const v = new Array<number>(n).fill(0);
    for (let i = j; i < n; i++) v[i] = A[j][i];
    v[j] -= alpha;
    let vnorm2 = 0;
    for (let i = j; i < n; i++) vnorm2 += v[i] * v[i];
    if (vnorm2 === 0) continue;
    for (let c = j; c < p; c++) {
      let dot = 0;
      for (let i = j; i < n; i++) dot += v[i] * A[c][i];
      const f = (2 * dot) / vnorm2;
      for (let i = j; i < n; i++) A[c][i] -= f * v[i];
    }
    let dot = 0;
    for (let i = j; i < n; i++) dot += v[i] * b[i];
    const f = (2 * dot) / vnorm2;
    for (let i = j; i < n; i++) b[i] -= f * v[i];
  }
  const R = Array.from({ length: p }, (_, i) => Array.from({ length: p }, (_, j) => (j >= i ? A[j][i] : 0)));
  return { R, qty: b.slice(0, p), rankDeficient };
}

/** Inverse of an upper-triangular matrix. */
function invUpper(R: number[][]): number[][] {
  const p = R.length;
  const inv = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  for (let j = 0; j < p; j++) {
    inv[j][j] = 1 / R[j][j];
    for (let i = j - 1; i >= 0; i--) {
      let s = 0;
      for (let k = i + 1; k <= j; k++) s += R[i][k] * inv[k][j];
      inv[i][j] = -s / R[i][i];
    }
  }
  return inv;
}

function r2Of(y: number[], cols: number[][]): number | null {
  // R² of y regressed on cols + intercept (used for VIF)
  const n = y.length;
  const X = [new Array<number>(n).fill(1), ...cols];
  const { R, qty, rankDeficient } = householderQR(X, y);
  if (rankDeficient.length) return 1;
  const p = X.length;
  const beta = new Array<number>(p).fill(0);
  for (let i = p - 1; i >= 0; i--) {
    let s = qty[i];
    for (let k = i + 1; k < p; k++) s -= R[i][k] * beta[k];
    beta[i] = s / R[i][i];
  }
  const my = sum(y) / n;
  let sse = 0, sst = 0;
  for (let i = 0; i < n; i++) {
    let f = 0;
    for (let c = 0; c < p; c++) f += X[c][i] * beta[c];
    sse += (y[i] - f) ** 2;
    sst += (y[i] - my) ** 2;
  }
  return sst > 0 ? 1 - sse / sst : null;
}

/**
 * Ordinary least squares with intercept, solved by Householder QR (no normal equations,
 * so collinear designs degrade gracefully). Listwise deletion of missing values.
 */
export function ols(y: readonly Num[], xs: readonly (readonly Num[])[], names: readonly string[]): OlsResult {
  const N = y.length;
  const rows: number[] = [];
  for (let i = 0; i < N; i++) {
    if (!isNum(y[i])) continue;
    let ok = true;
    for (const x of xs) if (!isNum(x[i])) { ok = false; break; }
    if (ok) rows.push(i);
  }
  const n = rows.length;
  const k = xs.length + 1;
  const warnings: string[] = [];
  const yy = rows.map((i) => y[i] as number);
  const X = [new Array<number>(n).fill(1), ...xs.map((x) => rows.map((i) => x[i] as number))];
  const nm = ["(constante)", ...names];
  if (n <= k) throw new Error(`Observations insuffisantes : n = ${n} pour ${k} paramètres (il faut n > ${k}).`);
  // scale columns for conditioning (estimates rescaled back afterwards)
  const scale = X.map((c) => {
    const s = Math.sqrt(c.reduce((a, v) => a + v * v, 0) / n);
    return s > 0 ? s : 1;
  });
  const Xs = X.map((c, j) => c.map((v) => v / scale[j]));
  const { R, qty, rankDeficient } = householderQR(Xs, yy);
  if (rankDeficient.length) {
    const which = rankDeficient.map((j) => nm[j]).join(", ");
    throw new Error(`Colinéarité parfaite : ${which} est une combinaison linéaire des autres variables (ou constante). Retirez-la.`);
  }
  const betaS = new Array<number>(k).fill(0);
  for (let i = k - 1; i >= 0; i--) {
    let s = qty[i];
    for (let c = i + 1; c < k; c++) s -= R[i][c] * betaS[c];
    betaS[i] = s / R[i][i];
  }
  const beta = betaS.map((b, j) => b / scale[j]);
  const fitted = new Array<number>(n), residuals = new Array<number>(n);
  let sse = 0;
  for (let i = 0; i < n; i++) {
    let f = 0;
    for (let c = 0; c < k; c++) f += X[c][i] * beta[c];
    fitted[i] = f;
    residuals[i] = yy[i] - f;
    sse += residuals[i] ** 2;
  }
  const my = sum(yy) / n;
  let sst = 0;
  for (const v of yy) sst += (v - my) ** 2;
  const df = n - k;
  const r2 = sst > 0 ? Math.max(0, 1 - sse / sst) : 0;
  const adjR2 = df > 0 && sst > 0 ? 1 - (1 - r2) * ((n - 1) / df) : null;
  const sigma2 = df > 0 ? sse / df : null;
  // (XsᵀXs)⁻¹ = R⁻¹ R⁻ᵀ ; var(beta_j) = sigma² · [(XsᵀXs)⁻¹]_jj / scale_j²
  const Ri = invUpper(R);
  const vifs = xs.length >= 2 ? xs.map((_, j) => {
    const others = X.slice(1).filter((_, c) => c !== j);
    const r2j = r2Of(X[j + 1], others);
    return r2j == null ? null : r2j >= 1 ? Infinity : 1 / (1 - r2j);
  }) : xs.map(() => (xs.length === 1 ? 1 : null));
  const coefficients: OlsCoef[] = beta.map((b, j) => {
    let d = 0;
    for (let c = j; c < k; c++) d += Ri[j][c] * Ri[j][c];
    const se = sigma2 != null ? Math.sqrt((sigma2 * d)) / scale[j] : null;
    const t = se && se > 0 ? b / se : null;
    return { name: nm[j], estimate: b, se, t, p: t != null ? tPValue(t, df) : null, vif: j === 0 ? null : vifs[j - 1] };
  });
  const p1 = k - 1;
  const fStat = p1 > 0 && sigma2 && sigma2 > 0 ? ((sst - sse) / p1) / sigma2 : null;
  const fP = fStat != null ? 1 - fCdf(fStat, p1, df) : null;

  if (n < 30) warnings.push(`Petit échantillon (n = ${n}) : les p-values supposent des résidus normaux ; interprétez avec prudence.`);
  if (df < 10) warnings.push(`Peu de degrés de liberté (n − k = ${df}) : estimations instables.`);
  if (n < 10 * p1) warnings.push(`Règle empirique : au moins 10 observations par variable explicative (${10 * p1} ici, ${n} disponibles).`);
  for (const c of coefficients) {
    if (c.vif != null && c.vif >= 10) warnings.push(`Multicolinéarité forte : VIF(${c.name}) = ${Number.isFinite(c.vif) ? c.vif.toFixed(1) : "∞"} (≥ 10). Coefficients et erreurs-types peu fiables.`);
    else if (c.vif != null && c.vif >= 5) warnings.push(`Multicolinéarité modérée : VIF(${c.name}) = ${c.vif.toFixed(1)} (≥ 5).`);
  }
  return { n, dropped: N - n, k, df, coefficients, r2, adjR2, sigma: sigma2 != null ? Math.sqrt(sigma2) : null, fStat, fP, fitted, residuals, rows, warnings };
}

/** F distribution CDF via the incomplete beta. */
export function fCdf(f: number, d1: number, d2: number): number {
  if (!(f > 0)) return 0;
  return incompleteBeta((d1 * f) / (d1 * f + d2), d1 / 2, d2 / 2);
}

/* ───────────────────────── outliers ───────────────────────── */

export type OutlierMethod = "zscore" | "iqr" | "mad";

export type Outlier = { index: number; value: number; score: number; reason: string };

export type OutlierResult = {
  method: OutlierMethod;
  threshold: number;
  count: number;
  missing: number;
  /** [low, high] bounds in data units when they exist */
  bounds: [number, number] | null;
  outliers: Outlier[];
  note: string | null;
};

const f4 = (v: number) => (Math.abs(v) >= 1e6 || (Math.abs(v) < 1e-3 && v !== 0) ? v.toExponential(3) : Number(v.toPrecision(6)).toLocaleString("fr-FR", { maximumFractionDigits: 6, useGrouping: false }));
const fr = (v: number) => String(v).replace(".", ",");

/**
 * z-score: |x − mean| / sd > threshold (default 3).
 * IQR (Tukey): x < Q1 − k·IQR or x > Q3 + k·IQR (default k = 1.5).
 * MAD (Iglewicz–Hoaglin): |0.6745 (x − median) / MAD| > threshold (default 3.5).
 */
export function outliers(values: readonly Num[], method: OutlierMethod, threshold?: number): OutlierResult {
  const { vals, idx, missing } = finite(values);
  const thr = threshold ?? (method === "zscore" ? 3 : method === "iqr" ? 1.5 : 3.5);
  const res: OutlierResult = { method, threshold: thr, count: vals.length, missing, bounds: null, outliers: [], note: null };
  if (vals.length < 3) { res.note = "Moins de 3 valeurs exploitables."; return res; }
  if (method === "zscore") {
    const d = descriptive(vals);
    const m = d.mean!, s = d.stdev!;
    if (!s) { res.note = "Écart-type nul : aucune dispersion."; return res; }
    res.bounds = [m - thr * s, m + thr * s];
    vals.forEach((v, i) => {
      const z = (v - m) / s;
      if (Math.abs(z) > thr) res.outliers.push({ index: idx[i], value: v, score: z, reason: `z = ${fr(Number(z.toFixed(2)))} (|z| > ${fr(thr)}) ; moyenne ${f4(m)}, écart-type ${f4(s)}` });
    });
  } else if (method === "iqr") {
    const sorted = [...vals].sort((a, b) => a - b);
    const q1 = quantileSorted(sorted, 0.25)!, q3 = quantileSorted(sorted, 0.75)!;
    const iqr = q3 - q1;
    const lo = q1 - thr * iqr, hi = q3 + thr * iqr;
    res.bounds = [lo, hi];
    if (iqr === 0) res.note = "IQR nul : toute valeur différente de la médiane est signalée.";
    vals.forEach((v, i) => {
      if (v < lo) res.outliers.push({ index: idx[i], value: v, score: iqr ? (v - q1) / iqr : -Infinity, reason: `< Q1 − ${fr(thr)}×IQR = ${f4(lo)} (Q1 ${f4(q1)}, IQR ${f4(iqr)})` });
      else if (v > hi) res.outliers.push({ index: idx[i], value: v, score: iqr ? (v - q3) / iqr : Infinity, reason: `> Q3 + ${fr(thr)}×IQR = ${f4(hi)} (Q3 ${f4(q3)}, IQR ${f4(iqr)})` });
    });
  } else {
    const med = median(vals)!;
    const mad = median(vals.map((v) => Math.abs(v - med)))!;
    if (mad === 0) { res.note = "MAD nul (plus de la moitié des valeurs sont identiques) : méthode inapplicable, essayez IQR ou z-score."; return res; }
    res.bounds = [med - (thr * mad) / 0.6745, med + (thr * mad) / 0.6745];
    vals.forEach((v, i) => {
      const mz = (0.6745 * (v - med)) / mad;
      if (Math.abs(mz) > thr) res.outliers.push({ index: idx[i], value: v, score: mz, reason: `z modifié = ${fr(Number(mz.toFixed(2)))} (|z| > ${fr(thr)}) ; médiane ${f4(med)}, MAD ${f4(mad)}` });
    });
  }
  res.outliers.sort((a, b) => Math.abs(b.score) - Math.abs(a.score) || a.index - b.index);
  return res;
}

/* ───────────────────────── projection ───────────────────────── */

export type Scenario = { name: string; /** one rate per year (decimal, 0.05 = 5 %); the last rate repeats if shorter than the horizon */ rates: number[] };

export type ProjectionRow = { period: number; values: (number | null)[] };

/** Compound projection: V_t = V_{t−1} · (1 + g_t). Period 0 is the base value. */
export function project(base: number, horizon: number, scenarios: readonly Scenario[]): ProjectionRow[] {
  if (!isNum(base)) throw new Error("Valeur de départ invalide.");
  const h = Math.max(0, Math.min(200, Math.floor(horizon)));
  const rows: ProjectionRow[] = [{ period: 0, values: scenarios.map(() => base) }];
  const cur = scenarios.map(() => base as number | null);
  for (let t = 1; t <= h; t++) {
    rows.push({
      period: t,
      values: scenarios.map((s, j) => {
        const g = s.rates.length ? s.rates[Math.min(t - 1, s.rates.length - 1)] : NaN;
        const prev = cur[j];
        const v = prev != null && isNum(g) ? prev * (1 + g) : null;
        cur[j] = isNum(v) ? v : null;
        return cur[j];
      }),
    });
  }
  return rows;
}

/** CAGR between two values over `years`. */
export function cagr(start: number, end: number, years: number): number | null {
  if (!(start > 0) || !(end > 0) || !(years > 0)) return null;
  return Math.pow(end / start, 1 / years) - 1;
}

/* ───────────────────────── sensitivity ───────────────────────── */

/**
 * Fixed, safe catalogue of two-variable formulas (no eval). `k` is an optional constant.
 */
export const FORMULAS = {
  mul: { label: "A × B", needsK: false, fn: (a: number, b: number) => a * b },
  div: { label: "A ÷ B", needsK: false, fn: (a: number, b: number) => a / b },
  add: { label: "A + B", needsK: false, fn: (a: number, b: number) => a + b },
  sub: { label: "A − B", needsK: false, fn: (a: number, b: number) => a - b },
  grow: { label: "A × (1 + B)", needsK: false, fn: (a: number, b: number) => a * (1 + b) },
  compound: { label: "A × (1 + B)^k", needsK: true, fn: (a: number, b: number, k: number) => a * Math.pow(1 + b, k) },
  discount: { label: "A ÷ (1 + B)^k", needsK: true, fn: (a: number, b: number, k: number) => a / Math.pow(1 + b, k) },
  gordon: { label: "A × (1 + k) ÷ (B − k)", needsK: true, fn: (a: number, b: number, k: number) => (b - k <= 0 ? NaN : (a * (1 + k)) / (b - k)) },
  multiple: { label: "A × B − k", needsK: true, fn: (a: number, b: number, k: number) => a * b - k },
} as const;

export type FormulaId = keyof typeof FORMULAS;

export function evalFormula(id: FormulaId, a: number, b: number, k = 0): number | null {
  const f = FORMULAS[id];
  if (!f) throw new Error(`Formule inconnue : ${String(id)}`);
  const v = f.fn(a, b, k);
  return isNum(v) ? v : null;
}

/** `steps` evenly spaced values from min to max inclusive (steps ≥ 2, capped at 101). */
export function linspace(min: number, max: number, steps: number): number[] {
  const s = Math.max(2, Math.min(101, Math.floor(steps)));
  return Array.from({ length: s }, (_, i) => (i === s - 1 ? max : min + ((max - min) * i) / (s - 1)));
}

export function oneWay(id: FormulaId, vary: "a" | "b", values: readonly number[], fixed: number, k = 0): { input: number; output: number | null }[] {
  return values.map((v) => ({ input: v, output: vary === "a" ? evalFormula(id, v, fixed, k) : evalFormula(id, fixed, v, k) }));
}

/** grid[i][j] = f(a_i, b_j). */
export function twoWay(id: FormulaId, aValues: readonly number[], bValues: readonly number[], k = 0): (number | null)[][] {
  return aValues.map((a) => bValues.map((b) => evalFormula(id, a, b, k)));
}
