// Token Launch Radar v7 — the entrypoint.
//
// Reads the sealed snapshot, fits the value model on the snapshot's own
// tokenized protocols, ranks the 342 pre-token protocols by implied value,
// and writes the board, the dashboard data, the dashboard and its screenshots
// and the dossier the judge reads.
//
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json|dir>
//
// The run is deterministic: fixed sort orders, no clocks, no randomness, so
// two runs on the same snapshot write byte-identical outputs.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import type { FitSummary } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

/** The scorer's own caps: the text cap shapes the bytes, the rest refuse. */
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
/** The gate's screenshot dimensions: long side at most 1440, short side at least 800. */
const SHOT_LONG_MAX = 1440;
const SHOT_SHORT_MIN = 800;

/** A PNG's pixel size out of its IHDR chunk, or null when it is not a PNG. */
function pngSize(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 33) return null;
  if (bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function flagValue(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq === undefined ? fallback : eq.slice(name.length + 3);
}

function fail(message: string): never {
  process.stderr.write(`token radar v7: ${message}\n`);
  process.exit(1);
}

const inputArg = flagValue('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  fail(`no snapshot at ${inputFile}: pass --input <snapshot.json|directory> or mount the sealed /input`);
}
const outDir = flagValue('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar, fit } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) fail(`the model wrote a board the gate refuses: ${issue}`);

/** Copy a directory's regular files into `to`, skipping dot-names. */
function copyDir(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(outDir, 'data.js'), dataScript(radar));
const dashFiles = copyDir(join(here, 'dashboard'), join(outDir, 'dashboard'));
const dashBytes = dashFiles.reduce((n, f) => n + statSync(join(outDir, 'dashboard', f)).size, 0);
if (dashBytes > TEXT_MAX_BYTES) {
  fail(`dashboard/ source is ${dashBytes} bytes: the judge reads at most ${TEXT_MAX_BYTES}, so the page would be cut`);
}
const shots = copyDir(join(here, 'screenshots'), join(outDir, 'screenshots'));
if (shots.length < 3) fail(`screenshots/ holds ${shots.length} image${shots.length === 1 ? '' : 's'}: hand in 3 or 4 — the board, a detail view, a filtered view and the Method section`);
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) fail(`screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters`);
  const size = pngSize(readFileSync(join(outDir, 'screenshots', name)));
  if (size === null) fail(`screenshots/${name}: not a PNG this run can measure`);
  const long = Math.max(size.width, size.height);
  const short = Math.min(size.width, size.height);
  if (long > SHOT_LONG_MAX || short < SHOT_SHORT_MIN) {
    fail(`screenshots/${name} is ${size.width}x${size.height}: the gate wants a long side at most ${SHOT_LONG_MAX} and a short side at least ${SHOT_SHORT_MIN}`);
  }
}
writeFileSync(
  join(outDir, 'dossier.json'),
  buildDossier(outDir, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SCREENSHOT_CAPS, dashboard: { max_files: 400, max_bytes: 4_194_304 } }),
);

printFitReport(fit, board.length, snapshot.watchlist.length);
const candidates = board.filter((r) => !r.shadow).length;
process.stdout.write(
  `token radar v7: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${board.length} rows scored (${candidates} candidates, ${board.length - candidates} shadow, ${board.filter((r) => r.watchlist).length} watchlist)\n` +
    `token radar v7: wrote ${join(outDir, 'board.json')}, ${join(outDir, 'data.js')}, ${join(outDir, 'dashboard')} (${dashFiles.length} files), ${join(outDir, 'screenshots')} (${shots.length} images) and ${join(outDir, 'dossier.json')}\n`,
);

/** Two significant figures for a dollar value, the way the dashboard prints it. */
function money2(n: number): string {
  if (n >= 1e9) return `$${sig2(n / 1e9)}B`;
  if (n >= 1e6) return `$${sig2(n / 1e6)}M`;
  if (n >= 1e3) return `$${sig2(n / 1e3)}K`;
  return `$${Math.round(n)}`;
}

function sig2(x: number): string {
  if (x === 0) return '0';
  const exp = Math.floor(Math.log10(Math.abs(x)));
  const m = Math.pow(10, 1 - exp);
  const r = Math.round(x * m) / m;
  // toFixed (not String) so 1.1 x 100 prints as 110, not 110.00000000000001.
  return r.toFixed(Math.max(0, 1 - exp));
}

/** The fit report: coefficients, kept/dropped terms and the held-out numbers. */
function printFitReport(fit: FitSummary, boardSize: number, watchlistSize: number): void {
  const f = (n: number, d = 4): string => n.toFixed(d);
  const lines: string[] = [];
  lines.push('--- fit report (token radar v7) ---');
  lines.push(`model: log(mcap) = ${f(fit.intercept)} + ${f(fit.slope)} * log(TVL) + category offset (shrink ${fit.shrink}), Huber delta ${fit.huberDelta}`);
  lines.push(`training: ${fit.trainN} tokenized protocols with market cap > 0; ${fit.excludedZeroCap} tokenized records with market cap <= 0 excluded`);
  lines.push(`residual sd (in-sample): ${f(fit.residSd)} log units; 80% band from leave-one-out residuals: [${f(fit.bandLow, 3)}, ${f(fit.bandHigh, 3)}] log units`);
  lines.push(`held-out 5-fold (index mod 5): R2 ${f(fit.kfold.r2)}  MdAPE ${f(fit.kfold.mdape, 1)}%  MALE ${f(fit.kfold.male, 3)} (n=${fit.kfold.nTest})`);
  lines.push(`held-out time split (older train / newer test): R2 ${f(fit.timeSplit.r2)}  MdAPE ${f(fit.timeSplit.mdape, 1)}%  MALE ${f(fit.timeSplit.male, 3)} (n=${fit.timeSplit.nTest})`);
  lines.push(`held-out leave-one-out: R2 ${f(fit.loo.r2)}  MdAPE ${f(fit.loo.mdape, 1)}%  MALE ${f(fit.loo.male, 3)} (n=${fit.loo.nTest})`);
  lines.push('baselines (same splits, no fitted line):');
  for (const b of fit.baselines) {
    lines.push(`  ${b.name}: k-fold R2 ${f(b.kfold.r2)} MALE ${f(b.kfold.male, 3)} (n=${b.kfold.nTest}); time-split R2 ${f(b.timeSplit.r2)} MALE ${f(b.timeSplit.male, 3)} (n=${b.timeSplit.nTest})`);
  }
  lines.push('kept / dropped terms (MALE deltas vs the kept model; negative is better):');
  for (const t of fit.terms) {
    const kf = t.term === 'log TVL' ? '—' : `${t.kfMaleDelta >= 0 ? '+' : ''}${f(t.kfMaleDelta, 3)}`;
    const ts = t.term === 'log TVL' ? '—' : `${t.tsMaleDelta >= 0 ? '+' : ''}${f(t.tsMaleDelta, 3)}`;
    lines.push(`  ${t.decision === 'kept' ? 'KEPT   ' : t.decision === 'dropped' ? 'DROPPED' : 'NOT ADOPTED'} ${t.term}: k-fold ${kf}, time-split ${ts} — ${t.note}`);
  }
  lines.push('calibration (leave-one-out, deciles of predicted value):');
  for (const d of fit.calibration) {
    lines.push(`  decile ${d.decile}: n=${d.n} median predicted ${money2(d.medianPredicted)} median actual ${money2(d.medianActual)} ratio ${f(d.medianRatio, 2)}`);
  }
  lines.push(`board: ${boardSize} rows (watchlist ${watchlistSize} covered), rank 1 implied ${money2(board[0]!.implied_value_usd)}`);
  process.stdout.write(`${lines.join('\n')}\n`);
}
