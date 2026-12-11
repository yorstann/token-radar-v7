// The fit: a Huber-robust line for log market cap on log TVL, plus shrunk
// per-category offsets, all fitted on the snapshot's own tokenized protocols.
//
// Why this shape: the snapshot's 128 usable tokenized protocols (market cap > 0)
// carry a weak, outlier-heavy link between TVL and market cap (in-sample R^2 of
// log TVL alone is 0.19; eight protocols sit 4+ log units off the line). A plain
// least-squares line is dragged around by those extremes, so the line is fitted
// by Huber IRLS (downweights residuals past 1.345 robust sigmas) and each
// category then gets a shrunk offset on the residuals. Every extra term the
// exploration tried -- log age, chain count, 7d momentum, interactions, a
// quadratic in age, ridge penalties, OLS/Huber ensembles, dropping the CEX
// training rows -- made held-out error worse in at least one of the two
// validations (5-fold and a time split), so none of them is in the model.
// The kept/dropped table, with the held-out deltas, is in the dashboard.

/** One protocol the model can learn from: a tokenized record with a real cap. */
export interface FitRow {
  slug: string;
  category: string | null;
  tvl: number;
  /** log(market cap), the target. */
  y: number;
}

/** Held-out error of one validation: R^2 on the log scale, median absolute
 *  percentage error on dollars, mean absolute log error. */
export interface ValidationScore {
  r2: number;
  mdape: number;
  male: number;
  nTest: number;
}

/** The three validations the model is selected and reported on. */
export interface ValidationReport {
  kfold: ValidationScore;
  timeSplit: ValidationScore;
  loo: ValidationScore;
}

/** A fitted model: the Huber line plus the category offsets. */
export interface FittedModel {
  intercept: number;
  slope: number;
  /** Category -> shrunk offset on the log scale (0 when the category has no
   *  tokenized member to learn from). */
  offsets: Map<string, number>;
  /** Robust residual scale from the full fit. */
  scale: number;
  /** In-sample residual standard deviation. */
  residSd: number;
  /** Shrinkage strength the offsets were fitted with. */
  shrink: number;
}

/** The Huber tuning constant: residuals past this many robust sigmas are downweighted. */
export const HUBER_DELTA = 1.345;
/** Category offsets shrink toward zero with this pseudo-count. */
export const OFFSET_SHRINK = 20;
/** IRLS stops after this many passes or when the line stops moving. */
const IRLS_MAX_PASSES = 40;
const IRLS_TOL = 1e-11;

/** Median of numbers (average of the two middles when the count is even). */
export function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const n = s.length;
  if (n === 0) return 0;
  return n % 2 === 1 ? s[(n - 1) / 2]! : (s[n / 2 - 1]! + s[n / 2]!) / 2;
}

/** A percentile with linear interpolation, the way numpy's default does it. */
export function percentile(values: number[], q: number): number {
  const s = [...values].sort((a, b) => a - b);
  if (s.length === 0) return 0;
  if (s.length === 1) return s[0]!;
  const pos = (q / 100) * (s.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return s[lo]!;
  return s[lo]! + (s[hi]! - s[lo]!) * (pos - lo);
}

/** Solve a small dense linear system by Gaussian elimination with partial pivoting. */
export function solveLinear(a: number[][], b: number[]): number[] {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(m[r]![col]!) > Math.abs(m[pivot]![col]!)) pivot = r;
    const tmp = m[col]!;
    m[col] = m[pivot]!;
    m[pivot] = tmp;
    const pv = m[col]![col]!;
    if (Math.abs(pv) < 1e-300) throw new Error('solveLinear: singular system');
    for (let r = col + 1; r < n; r++) {
      const f = m[r]![col]! / pv;
      for (let c = col; c <= n; c++) m[r]![c] = m[r]![c]! - f * m[col]![c]!;
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = m[r]![n]!;
    for (let c = r + 1; c < n; c++) s -= m[r]![c]! * x[c]!;
    x[r] = s / m[r]![r]!;
  }
  return x;
}

/** Least squares for y ~ 1 + x, solved through the normal equations. */
export function olsLine(xs: number[], ys: number[]): [number, number] {
  const n = xs.length;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    sx += xs[i]!;
    sy += ys[i]!;
    sxx += xs[i]! * xs[i]!;
    sxy += xs[i]! * ys[i]!;
  }
  const [b0, b1] = solveLinear(
    [
      [n, sx],
      [sx, sxx],
    ],
    [sy, sxy],
  );
  return [b0!, b1!];
}

/** A Huber line for y ~ 1 + x: least squares, then reweighted passes that pull
 *  the weight of far-out residuals down to 1/|u|. Starts at the OLS line. */
export function huberLine(xs: number[], ys: number[], delta = HUBER_DELTA): [number, number] {
  let [b0, b1] = olsLine(xs, ys);
  const n = xs.length;
  for (let pass = 0; pass < IRLS_MAX_PASSES; pass++) {
    const resid = ys.map((y, i) => y - (b0 + b1 * xs[i]!));
    const med = median(resid);
    const mad = median(resid.map((r) => Math.abs(r - med)));
    const scale = 1.4826 * mad + 1e-9;
    let sw = 0;
    let swx = 0;
    let swy = 0;
    let swxx = 0;
    let swxy = 0;
    for (let i = 0; i < n; i++) {
      const u = resid[i]! / (delta * scale);
      const w = Math.abs(u) <= 1 ? 1 : 1 / Math.abs(u);
      sw += w;
      swx += w * xs[i]!;
      swy += w * ys[i]!;
      swxx += w * xs[i]! * xs[i]!;
      swxy += w * xs[i]! * ys[i]!;
    }
    const [nb0, nb1] = solveLinear(
      [
        [sw, swx],
        [swx, swxx],
      ],
      [swy, swxy],
    );
    const shift = Math.max(Math.abs(nb0! - b0), Math.abs(nb1! - b1));
    b0 = nb0!;
    b1 = nb1!;
    if (shift < IRLS_TOL) break;
  }
  return [b0, b1];
}

/** The shrunk per-category offsets of a residual vector. */
export class CategoryOffsets {
  readonly shrink: number;
  readonly globalMean: number;
  readonly offsets = new Map<string, number>();

  constructor(rows: FitRow[], resid: number[], shrink = OFFSET_SHRINK) {
    this.shrink = shrink;
    this.globalMean = resid.reduce((a, b) => a + b, 0) / resid.length;
    const sums = new Map<string, { sum: number; n: number }>();
    for (let i = 0; i < rows.length; i++) {
      const c = rows[i]!.category ?? '';
      const e = sums.get(c) ?? { sum: 0, n: 0 };
      e.sum += resid[i]! - this.globalMean;
      e.n += 1;
      sums.set(c, e);
    }
    for (const [c, e] of sums) {
      this.offsets.set(c, (e.n / (e.n + shrink)) * (e.sum / e.n));
    }
  }

  at(category: string | null): number {
    return this.offsets.get(category ?? '') ?? 0;
  }
}

/** Fit the line and the offsets on a set of training rows. */
export function fitModel(rows: FitRow[], shrink = OFFSET_SHRINK): FittedModel {
  const xs = rows.map((r) => Math.log(r.tvl));
  const ys = rows.map((r) => r.y);
  const [intercept, slope] = huberLine(xs, ys);
  const resid = ys.map((y, i) => y - (intercept + slope * xs[i]!));
  const offs = new CategoryOffsets(rows, resid, shrink);
  const med = median(resid);
  const scale = 1.4826 * median(resid.map((r) => Math.abs(r - med))) + 1e-9;
  const mean = resid.reduce((a, b) => a + b, 0) / resid.length;
  const residSd = Math.sqrt(resid.reduce((a, r) => a + (r - mean) * (r - mean), 0) / resid.length);
  return { intercept, slope, offsets: offs.offsets, scale, residSd, shrink };
}

/** The model's log-scale prediction for one protocol. */
export function predictLog(model: FittedModel, tvl: number, category: string | null): number {
  return model.intercept + model.slope * Math.log(tvl) + (model.offsets.get(category ?? '') ?? 0);
}

/** Score one validation's predictions against the truth. */
export function scoreValidation(truth: number[], pred: number[]): ValidationScore {
  const n = truth.length;
  const mean = truth.reduce((a, b) => a + b, 0) / n;
  let ssRes = 0;
  let ssTot = 0;
  const apes: number[] = [];
  let absLog = 0;
  for (let i = 0; i < n; i++) {
    ssRes += (truth[i]! - pred[i]!) * (truth[i]! - pred[i]!);
    ssTot += (truth[i]! - mean) * (truth[i]! - mean);
    apes.push((Math.abs(Math.exp(pred[i]!) - Math.exp(truth[i]!)) / Math.exp(truth[i]!)) * 100);
    absLog += Math.abs(truth[i]! - pred[i]!);
  }
  return {
    r2: 1 - ssRes / ssTot,
    mdape: median(apes),
    male: absLog / n,
    nTest: n,
  };
}

/** Fit on `train`, predict `test`. Both are slices of the same slug-sorted list. */
function fitAndPredict(train: FitRow[], test: FitRow[]): number[] {
  const model = fitModel(train);
  return test.map((r) => predictLog(model, r.tvl, r.category));
}

/**
 * The three validations, all honest (every fitted quantity is learned on the
 * training side only):
 * - k-fold: fold = index mod 5 after sorting by slug.
 * - time split: train on protocols listed before the median listing age (or with
 *   no listing date), test on the newer half.
 * - leave-one-out: refit 128 times, each row held out once.
 */
export function validateAll(rows: FitRow[], ages: (number | null)[]): ValidationReport {
  const n = rows.length;
  const truth = rows.map((r) => r.y);

  const kPred = new Array<number>(n).fill(0);
  for (let k = 0; k < 5; k++) {
    const teIdx = rows.map((_, i) => i).filter((i) => i % 5 === k);
    const trIdx = rows.map((_, i) => i).filter((i) => i % 5 !== k);
    const p = fitAndPredict(
      trIdx.map((i) => rows[i]!),
      teIdx.map((i) => rows[i]!),
    );
    teIdx.forEach((idx, j) => {
      kPred[idx] = p[j]!;
    });
  }
  const kfold = scoreValidation(truth, kPred);

  const knownAges = ages.filter((a): a is number => a !== null).sort((a, b) => a - b);
  const medAge = knownAges[Math.floor(knownAges.length / 2)]!;
  const trIdx: number[] = [];
  const teIdx: number[] = [];
  for (let i = 0; i < n; i++) {
    if (ages[i] === null || ages[i]! < medAge) trIdx.push(i);
    else teIdx.push(i);
  }
  const tsPred = fitAndPredict(
    trIdx.map((i) => rows[i]!),
    teIdx.map((i) => rows[i]!),
  );
  const timeSplit = scoreValidation(
    teIdx.map((i) => truth[i]!),
    tsPred,
  );

  const looPred = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    const tr = rows.filter((_, j) => j !== i);
    looPred[i] = fitAndPredict(tr, [rows[i]!])[0]!;
  }
  const loo = scoreValidation(truth, looPred);

  return { kfold, timeSplit, loo };
}

/** A baseline's held-out scores under the same two validations as the model. */
export interface BaselineScore {
  name: string;
  kfold: ValidationScore;
  timeSplit: ValidationScore;
}

/**
 * Two no-line baselines, scored on the same splits as the model, so the
 * model's R² has something to be judged against:
 * - median mcap/TVL ratio: predict log(median train ratio x TVL).
 * - intercept-only: predict the train mean of log(mcap) for every row.
 * Both are fitted on the training side only, exactly like the model.
 */
export function validateBaselines(rows: FitRow[], ages: (number | null)[]): BaselineScore[] {
  const n = rows.length;
  const truth = rows.map((r) => r.y);

  const predict = (kind: 'ratio' | 'intercept', train: FitRow[], test: FitRow[]): number[] => {
    if (kind === 'intercept') {
      const mean = train.reduce((a, r) => a + r.y, 0) / train.length;
      return test.map(() => mean);
    }
    const ratios = train.map((r) => Math.exp(r.y) / r.tvl).sort((a, b) => a - b);
    const med = median(ratios);
    return test.map((r) => Math.log(med * r.tvl));
  };

  const score = (kind: 'ratio' | 'intercept', trIdx: number[], teIdx: number[]): ValidationScore =>
    scoreValidation(
      teIdx.map((i) => truth[i]!),
      predict(kind, trIdx.map((i) => rows[i]!), teIdx.map((i) => rows[i]!)),
    );

  // k-fold: fold = index mod 5 after sorting by slug (same as validateAll).
  const kf = (kind: 'ratio' | 'intercept'): ValidationScore => {
    const pred = new Array<number>(n).fill(0);
    for (let k = 0; k < 5; k++) {
      const teIdx = rows.map((_, i) => i).filter((i) => i % 5 === k);
      const trIdx = rows.map((_, i) => i).filter((i) => i % 5 !== k);
      const p = predict(kind, trIdx.map((i) => rows[i]!), teIdx.map((i) => rows[i]!));
      teIdx.forEach((idx, j) => {
        pred[idx] = p[j]!;
      });
    }
    return scoreValidation(truth, pred);
  };

  // Time split: train on protocols listed before the median listing age.
  const knownAges = ages.filter((a): a is number => a !== null).sort((a, b) => a - b);
  const medAge = knownAges[Math.floor(knownAges.length / 2)]!;
  const trIdx: number[] = [];
  const teIdx: number[] = [];
  for (let i = 0; i < n; i++) {
    if (ages[i] === null || ages[i]! < medAge) trIdx.push(i);
    else teIdx.push(i);
  }

  return (['ratio', 'intercept'] as const).map((kind) => ({
    name: kind === 'ratio' ? 'Median mcap/TVL ratio' : 'Intercept-only',
    kfold: kf(kind),
    timeSplit: score(kind, trIdx, teIdx),
  }));
}

/** Leave-one-out predictions of the full model (for intervals and calibration). */
export function looPredictions(rows: FitRow[]): number[] {
  const n = rows.length;
  const out = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    const tr = rows.filter((_, j) => j !== i);
    out[i] = fitAndPredict(tr, [rows[i]!])[0]!;
  }
  return out;
}

/** One decile of the calibration table: predicted vs actual medians. */
export interface CalibrationDecile {
  decile: number;
  n: number;
  medianPredicted: number;
  medianActual: number;
  medianRatio: number;
}

/** The predicted-vs-actual table, deciles of the leave-one-out predictions. */
export function calibrationTable(rows: FitRow[], looPred: number[]): CalibrationDecile[] {
  const order = rows.map((_, i) => i).sort((a, b) => looPred[a]! - looPred[b]!);
  const out: CalibrationDecile[] = [];
  for (let k = 0; k < 10; k++) {
    const sel = order.slice(Math.floor((k * rows.length) / 10), Math.floor(((k + 1) * rows.length) / 10));
    const preds = sel.map((i) => Math.exp(looPred[i]!));
    const actuals = sel.map((i) => Math.exp(rows[i]!.y));
    const ratios = sel.map((i) => Math.exp(rows[i]!.y) / Math.exp(looPred[i]!));
    out.push({
      decile: k + 1,
      n: sel.length,
      medianPredicted: median(preds),
      medianActual: median(actuals),
      medianRatio: median(ratios),
    });
  }
  return out;
}
