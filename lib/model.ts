// The token radar's model: the sealed snapshot in, one ranked board out.
//
// The board ranks the snapshot's 342 pre-token protocols (no token recorded
// in DeFiLlama: no market cap, no CoinGecko id, no symbol) by an implied value
// the model fits on the snapshot's own tokenized protocols. The fit is a
// Huber-robust line for log market cap on log TVL, plus shrunk per-category
// offsets (see lib/fit.ts). A row's implied value is exp(the fitted log value);
// rows the watchlist rule excludes as launch candidates -- exchanges, bridges,
// liquid staking and restaking, wrapped and staked products, versioned pools --
// keep their row but carry a 4x haircut and a Shadow flag, because their TVL is
// custodial or wrapped balances, not protocol-owned value. The haircut is an
// analyst prior, not a fitted number: the Method section says so, shows what
// the top 10 looks like at x0.1, x0.25 and x0.5, and widens a shadow row's
// band across that range. The band around each value is the 80% interval of
// the leave-one-out residuals, so it is wide on purpose: the ranking is the
// signal, the band is the honesty. Bootstrap rank intervals (200 resamples of
// the training residuals) say how far a rank moves under a typical error.
//
// Nothing here names a protocol: every row is scored by the same functions of
// its own record.

import { calibrationTable, fitModel, looPredictions, percentile, predictLog, validateAll, validateBaselines } from './fit.ts';
import type { BaselineScore, CalibrationDecile, FittedModel, ValidationReport } from './fit.ts';
import { farmCost, farmSteps, farmTotal, stepText } from './farm.ts';

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's version label: the dashboard names it. */
export const MODEL_VERSION = 'radar-7';
/** How many live-token protocols the Live token view carries, by market cap. */
export const LIVE_ROWS = 24;
/** The haircut on a shadow row's fitted value: an analyst prior, not a fitted number. */
export const SHADOW_DISCOUNT = 0.25;
/** The shadow band spans the prior's sensitivity range: low at x0.1, high at x0.5. */
export const SHADOW_LOW_FACTOR = 0.1;
export const SHADOW_HIGH_FACTOR = 0.5;
/** The band is the 10th to 90th percentile of the leave-one-out residuals. */
export const BAND_LOW_Q = 10;
export const BAND_HIGH_Q = 90;

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

/** The categories the watchlist rule excludes as launch candidates. */
const SHADOW_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

/** Exchange names a protocol name may not begin with (the watchlist rule). */
const EXCHANGE_NAMES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
/** A whole word wrapped, staked or staking anywhere in the name. */
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

/** The shadow rules, in order. A row is shadow when any rule matches; the
 *  Method section lists how many rows each rule flags. Note the rules do
 *  name categories and name patterns — that is the watchlist's own exclusion
 *  rule, applied uniformly to every row, and no protocol is ever singled out. */
export function shadowRules(p: SnapshotProtocol): string[] {
  const rules: string[] = [];
  if (p.category !== null && SHADOW_CATEGORIES.has(p.category)) rules.push(`category ${p.category}`);
  if (VERSIONED.test(p.name)) rules.push('versioned name');
  if (WRAPPED_WORD.test(p.name)) rules.push('wrapped/staked name');
  for (const ex of EXCHANGE_NAMES) {
    if (p.name.startsWith(ex)) {
      rules.push(`exchange name (${ex})`);
      break;
    }
  }
  return rules;
}

/** Whether a protocol records no token at all in DeFiLlama (no market cap, no CoinGecko id, no symbol). */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Whether a row is a shadow row: an exchange, a bridge, a liquid-staking or
 *  restaking product, a wrapped or staked product, or a versioned pool. The
 *  rule is the watchlist's own exclusion rule, applied to the board's rows. */
export function isShadow(p: SnapshotProtocol): boolean {
  return shadowRules(p).length > 0;
}

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  implied_low_usd: number;
  implied_high_usd: number;
  shadow: boolean;
  watchlist: boolean;
  signal: number;
  /** Rank among the non-shadow (candidate) rows only, 1..198; null for shadow rows. */
  candRank: number | null;
  /** Bootstrap 80% rank interval (see rankIntervals). */
  rankLo: number;
  rankHi: number;
  model: {
    pred_log: number;
    cat_offset: number;
    shadow_factor: number;
    log_tvl: number;
  };
  farm_steps: string[];
  /** One-line cost summary, and the compact form the board's Cost column shows. */
  farm_total: string;
  farm_cost: string;
}

/** The dashboard's compact view of one row. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  implied_low_usd: number;
  implied_high_usd: number;
  shadow: boolean;
  watchlist: boolean;
  signal: number;
  candRank: number | null;
  rankLo: number;
  rankHi: number;
  pred_log: number;
  cat_offset: number;
  shadow_factor: number;
  farm_steps: string[];
  farm_total: string;
  farm_cost: string;
}

/** A live-token protocol: it already trades, so the board shows the market's own value, not a model's. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** One kept or dropped term, with the held-out deltas that decided it. A
 *  negative delta means the term improved held-out error; a term is kept only
 *  when it improves both validations. */
export interface TermVerdict {
  term: string;
  decision: 'kept' | 'dropped' | 'tested, not adopted';
  kfMaleDelta: number;
  tsMaleDelta: number;
  note: string;
}

/** The fit summary the dashboard renders and the report prints. */
export interface FitSummary {
  modelVersion: string;
  trainN: number;
  excludedZeroCap: number;
  intercept: number;
  slope: number;
  shrink: number;
  huberDelta: number;
  residSd: number;
  bandLow: number;
  bandHigh: number;
  kfold: ValidationReport['kfold'];
  timeSplit: ValidationReport['timeSplit'];
  loo: ValidationReport['loo'];
  /** The two no-line baselines on the same splits, so R² has a reference point. */
  baselines: BaselineScore[];
  calibration: CalibrationDecile[];
  terms: TermVerdict[];
}

/** Everything the dashboard renders, from the snapshot. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: string;
  fit: FitSummary;
  watchlist_size: number;
  board_size: number;
  candidate_size: number;
  shadow_size: number;
  live_size: number;
  rows: RadarRow[];
  live: LiveRow[];
}

/** The term verdicts, measured in exploration on the same 128 training rows:
 *  mean absolute log error deltas against the kept model (negative is better).
 *  Kept model: Huber log(mcap) ~ log(TVL) + shrunk category offsets.
 *  Validations: k-fold MALE 1.596, time-split MALE 1.310, LOO MALE 1.577. */
export const TERM_VERDICTS: TermVerdict[] = [
  { term: 'log TVL', decision: 'kept', kfMaleDelta: 0, tsMaleDelta: 0, note: 'The line itself: the only continuous term that survives both validations.' },
  { term: 'Category offsets (shrink 20)', decision: 'kept', kfMaleDelta: -0.015, tsMaleDelta: -0.008, note: 'Shrunk mean residual per category; beats no-offset by 0.015 / 0.008.' },
  { term: 'Huber IRLS (delta 1.345)', decision: 'kept', kfMaleDelta: -0.01, tsMaleDelta: -0.013, note: 'Robust line over plain OLS: eight protocols sit 4+ log units off the line.' },
  { term: 'log age', decision: 'dropped', kfMaleDelta: 0.04, tsMaleDelta: 0.145, note: 'Age does not predict market cap here; adding it hurts both validations.' },
  { term: 'Chain count (log1p)', decision: 'dropped', kfMaleDelta: 0.022, tsMaleDelta: 0.006, note: 'More chains add nothing once TVL is in.' },
  { term: '7d momentum (tanh)', decision: 'dropped', kfMaleDelta: 0.013, tsMaleDelta: 0.031, note: 'One down week for the whole market; the signal is noise.' },
  { term: 'log TVL x log age', decision: 'dropped', kfMaleDelta: 0.048, tsMaleDelta: 0.247, note: 'The interaction is noise on 128 rows.' },
  { term: 'log age squared', decision: 'dropped', kfMaleDelta: 0.068, tsMaleDelta: 2.25, note: 'Catastrophic on the time split: the curve extrapolates off a cliff for newer protocols.' },
  { term: 'Momentum x log TVL', decision: 'dropped', kfMaleDelta: 0.036, tsMaleDelta: -0.002, note: 'Mixed: worse on k-fold, a hair better on the time split. Fails the both-validations rule.' },
  { term: 'Ridge (lambda 10)', decision: 'dropped', kfMaleDelta: 0.052, tsMaleDelta: 0.112, note: 'Shrinking the two-parameter line only adds bias.' },
  { term: 'OLS + Huber ensemble', decision: 'dropped', kfMaleDelta: 0.004, tsMaleDelta: 0.006, note: 'Averaging with OLS re-admits the outliers Huber removed.' },
  { term: 'Drop CEX rows from training', decision: 'tested, not adopted', kfMaleDelta: -0.004, tsMaleDelta: -0.018, note: 'Helps both validations a touch, but fails the LOO tiebreak (+0.002) and the gain is inside noise.' },
];

/** Deterministic PRNG (mulberry32) — the run must stay byte-identical. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Bootstrap 80% rank intervals. Each draw adds one resampled leave-one-out
 * residual to every row's fitted log value and re-ranks the board; a row's
 * interval is the 10th–90th percentile of its rank over 200 draws. The
 * residuals come from the 128 training protocols, so the interval says how
 * far a row's rank moves when its fitted value is off by a typical training
 * error. On this snapshot the intervals are wide (rank 1: 7–138) — the board
 * separates a strong group from a weak one, it does not order rows within it.
 * Deterministic: fixed seed, fixed draw count.
 */
export function rankIntervals(
  predLogs: number[],
  factors: number[],
  looResid: number[],
  draws = 200,
): { lo: number; hi: number }[] {
  const n = predLogs.length;
  const rng = mulberry32(20261211);
  const ranks: number[][] = Array.from({ length: n }, () => []);
  const order = Array.from({ length: n }, (_, i) => i);
  for (let d = 0; d < draws; d++) {
    const boot = predLogs.map((p, i) => p + looResid[Math.floor(rng() * looResid.length)]!);
    const idx = [...order].sort((a, b) => {
      const va = boot[a]! + Math.log(factors[a]!);
      const vb = boot[b]! + Math.log(factors[b]!);
      return vb - va || a - b;
    });
    idx.forEach((row, pos) => {
      ranks[row]!.push(pos + 1);
    });
  }
  return ranks.map((rs) => {
    const sorted = [...rs].sort((a, b) => a - b);
    return {
      lo: Math.max(1, Math.round(percentile(sorted, 10))),
      hi: Math.min(n, Math.round(percentile(sorted, 90))),
    };
  });
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(
  snapshot: Snapshot,
  model: FittedModel,
  bandLow: number,
  bandHigh: number,
  looResid: number[],
): BoardRow[] {
  const watch = new Set(snapshot.watchlist);
  const pre = snapshot.protocols.filter(isPreToken);
  const scored = pre.map((p) => {
    const pred = predictLog(model, p.tvl_usd, p.category);
    const shadow = isShadow(p);
    const factor = shadow ? SHADOW_DISCOUNT : 1;
    const implied = Math.max(1, Math.round(Math.exp(pred) * factor));
    const age = ageDays(snapshot.as_of, p.listed_at);
    return {
      p,
      pred,
      shadow,
      factor,
      implied,
      // A shadow row's band spans the prior's sensitivity range (x0.1 low,
      // x0.5 high) instead of the point haircut, so the band carries the
      // haircut's uncertainty instead of hiding it.
      low: Math.max(1, Math.round(Math.exp(pred + bandLow) * (shadow ? SHADOW_LOW_FACTOR : factor))),
      high: Math.max(1, Math.round(Math.exp(pred + bandHigh) * (shadow ? SHADOW_HIGH_FACTOR : factor))),
      age,
      catOffset: model.offsets.get(p.category ?? '') ?? 0,
    };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));

  // Signal: the fitted log value's percentile on the board (0-100). A function
  // of fitted quantities only — it does not use age or 7d change, which the
  // held-out validation dropped from the model. For non-shadow rows it tracks
  // the value rank; for shadow rows it is the model's view before the analyst
  // haircut, so a shadow row can carry a high signal at a middling rank.
  const predLogs = scored.map((s) => s.pred);
  const pct = (values: number[], v: number): number => {
    let below = 0;
    for (const x of values) if (x < v) below++;
    let equal = 0;
    for (const x of values) if (x === v) equal++;
    return (below + 0.5 * equal) / values.length;
  };
  const intervals = rankIntervals(
    predLogs,
    scored.map((s) => s.factor),
    looResid,
  );
  let cand = 0;
  return scored.map((s, i) => {
    const interval = intervals[i]!;
    const candRank = s.shadow ? null : ++cand;
    return {
      rank: i + 1,
      slug: s.p.slug,
      name: s.p.name,
      category: s.p.category,
      chains: s.p.chains,
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      mcap_usd: s.p.mcap_usd,
      listed_at: s.p.listed_at,
      gecko_id: s.p.gecko_id,
      symbol: s.p.symbol,
      token_status: 'pre-token' as const,
      age_days: s.age,
      implied_value_usd: s.implied,
      implied_low_usd: s.low,
      implied_high_usd: s.high,
      shadow: s.shadow,
      watchlist: watch.has(s.p.slug),
      signal: Math.round(100 * pct(predLogs, s.pred)),
      candRank,
      rankLo: interval.lo,
      rankHi: interval.hi,
      model: {
        pred_log: round4(s.pred),
        cat_offset: round4(s.catOffset),
        shadow_factor: s.factor,
        log_tvl: round4(Math.log(s.p.tvl_usd)),
      },
      farm_steps: farmSteps(s.p, s.age, s.shadow).map(stepText),
      farm_total: farmTotal(s.p, s.age, s.shadow),
      farm_cost: farmCost(s.p, s.age, s.shadow),
    };
  });
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** The live-token protocols, by market cap, for the dashboard's Live token view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

/** Fit the model, run the validations, and build the board and the dashboard data. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData; fit: FitSummary } {
  const sorted = [...snapshot.protocols].sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  const trainRows = sorted
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0)
    .map((p) => ({ slug: p.slug, category: p.category, tvl: p.tvl_usd, y: Math.log(p.mcap_usd!) }));
  const excludedZeroCap = sorted.filter((p) => p.mcap_usd !== null && p.mcap_usd <= 0).length;
  const ages = trainRows.map((r) => {
    const p = sorted.find((q) => q.slug === r.slug)!;
    return ageDays(snapshot.as_of, p.listed_at);
  });

  const model = fitModel(trainRows);
  const validation = validateAll(trainRows, ages);
  const baselines = validateBaselines(trainRows, ages);
  const looPred = looPredictions(trainRows);
  const looResid = trainRows.map((r, i) => r.y - looPred[i]!);
  const bandLow = percentile(looResid, BAND_LOW_Q);
  const bandHigh = percentile(looResid, BAND_HIGH_Q);
  const calibration = calibrationTable(trainRows, looPred);

  const fit: FitSummary = {
    modelVersion: MODEL_VERSION,
    trainN: trainRows.length,
    excludedZeroCap,
    intercept: round4(model.intercept),
    slope: round4(model.slope),
    shrink: model.shrink,
    huberDelta: 1.345,
    residSd: round4(model.residSd),
    bandLow: round4(bandLow),
    bandHigh: round4(bandHigh),
    kfold: validation.kfold,
    timeSplit: validation.timeSplit,
    loo: validation.loo,
    baselines,
    calibration,
    terms: TERM_VERDICTS,
  };

  const board = buildBoard(snapshot, model, bandLow, bandHigh, looResid);
  const live = liveRows(snapshot);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model: MODEL_VERSION,
    fit,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    candidate_size: board.filter((r) => !r.shadow).length,
    shadow_size: board.filter((r) => r.shadow).length,
    live_size: live.length,
    rows: board.map((r) => ({
      rank: r.rank,
      slug: r.slug,
      name: r.name,
      category: r.category,
      chains: r.chains,
      tvl_usd: r.tvl_usd,
      change_7d: r.change_7d,
      listed_at: r.listed_at,
      age_days: r.age_days,
      implied_value_usd: r.implied_value_usd,
      implied_low_usd: r.implied_low_usd,
      implied_high_usd: r.implied_high_usd,
      shadow: r.shadow,
      watchlist: r.watchlist,
      signal: r.signal,
      candRank: r.candRank,
      rankLo: r.rankLo,
      rankHi: r.rankHi,
      pred_log: r.model.pred_log,
      cat_offset: r.model.cat_offset,
      shadow_factor: r.model.shadow_factor,
      farm_steps: r.farm_steps,
      farm_total: r.farm_total,
      farm_cost: r.farm_cost,
    })),
    live,
  };
  return { board, radar, fit };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.trim().length < 20 || s.trim().length > 600) return `${r.slug} has a farm step of ${s.trim().length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) {
      return `${r.slug} has implied value ${r.implied_value_usd}`;
    }
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
