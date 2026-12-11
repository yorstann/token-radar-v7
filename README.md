# token-radar-v7

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/yorstann/token-radar-v7/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/yorstann/token-radar-v7/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Token Launch Radar v7: 198 pre-token launch candidates (plus 144 shadow rows) ranked by an implied value fitted on the snapshot's own tokenized protocols — a Huber-robust line for log market cap on log TVL, plus shrunk per-category offsets, with an honest held-out report and an 80% interval band on every row. Shadow rows (exchanges, bridges, wrapped/staked products) are hidden by default and carry a 4× haircut that is an analyst prior, not a fitted number.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json
```

Node 22.18 or later, standard library only. The program reads the sealed snapshot, fits the model at runtime, writes `board.json`, `data.js`, the dashboard, the screenshots and `dossier.json` to the output directory, and prints the fit report. Two runs on the same snapshot write byte-identical outputs.

## Method

**Training set.** The snapshot's 128 tokenized protocols with market cap greater than zero. Sixteen tokenized records carry a market cap of zero or less (dead or zero-cap tokens) and are excluded from fitting. Target: log market cap.

**Model.** `log(mcap) = 6.4624 + 0.5517 · log(TVL) + category offset (shrink 20)`, fitted by Huber IRLS (δ = 1.345). Implied value = exp(fitted log value), times 0.25 for shadow rows. The band is the 80% interval of the leave-one-out residuals, [−2.676, +2.182] log units. In-sample residual sd: 2.078 log units. The snapshot is dated 2026-11-14, four weeks before this entry was built: "no token recorded" means no token recorded in DeFiLlama as of that date.

**Held-out validation** (every fitted quantity learned on the training side only). Typical error is exp(mean abs log error): ×4.9 on the 5-fold means the model's dollar value is typically off by about a factor of five. The two baselines are scored on the same splits — the model beats both on every validation.

| Validation | R² (log) | Typical error | Mean abs log error | n |
|---|---|---|---|---|
| 5-fold (index mod 5, slug order) | 0.150 | ×4.9 | 1.596 | 128 |
| 5-fold — median mcap/TVL ratio (baseline) | −0.003 | ×6.0 | 1.794 | 128 |
| 5-fold — intercept-only (baseline) | −0.054 | ×6.3 | 1.834 | 128 |
| Time split (older train / newer test) | 0.283 | ×3.7 | 1.310 | 48 |
| Time split — median mcap/TVL ratio (baseline) | 0.115 | ×4.5 | 1.512 | 48 |
| Time split — intercept-only (baseline) | −0.005 | ×5.1 | 1.634 | 48 |
| Leave-one-out | 0.171 | ×4.8 | 1.577 | 128 |

**Ranks are not precise.** Bootstrapping the leave-one-out residuals (200 draws, board re-ranked) gives an 80% rank interval per row: the rank-1 row lands between 7th and 138th, the rank-40 row between 22nd and 269th. Read the board as a strong group and a weak group, not as a precise ordering within either. The 80% value band comes from leave-one-out residuals on already-tokenized protocols; its coverage on pre-token protocols is untested.

**Shadow rows and the haircut.** The 4× haircut is an analyst prior, not fitted: no validation can price it, because no shadow row has a market cap to learn from. How much it decides the top of the board: at ×0.1, 0 shadow rows in the top 10; at ×0.25 (used), 5; at ×0.5, 7; at ×1.0 (no haircut), 10. So the board hides shadow rows by default. A shadow row's band spans the prior's sensitivity range (low ×0.1, high ×0.5). Detection rules and rows flagged: category CEX 42, Liquid Staking 38, Bridge 28, Canonical Bridge 15, Liquid Restaking 3, Restaked BTC 2, wrapped/staked name 20, versioned name 11, exchange name prefix 14 — 144 total, 25 rows matching two or more rules. Bitfinex has a token (LEO) in the real world but the snapshot records none for it, so it is a shadow row here.

**Signal.** The Signal column is the fitted log value's percentile on the board (0–100) — the model's view before the shadow haircut. It uses no age or 7d change, which the validation dropped from the model.

**Farm plans.** Every candidate row carries a six-step plan on its cheapest chain on record, with chain-specific gas (Ethereum ≈$8 a transaction, Solana ≈$0.01, most others $0.02–$0.25); capital scales with TVL ($50–$250), the hold window with age (30–60 days), and the plan's total is printed with it and in the board's Cost column. Shadow rows have no farm plan: no launch is expected from them.

**Screenshots.** Four renders at 1440×900: the default board (shadow rows hidden), a shadow-row detail (Bitfinex), the watchlist-only filtered board, and the Method &amp; fit section.

**Kept and dropped terms.** A term is kept only when it improves held-out error in both validations. Kept: log TVL, category offsets (shrink 20), Huber over OLS. Dropped: log age (+0.040 / +0.145), chain count (+0.022 / +0.006), 7d momentum (+0.013 / +0.031), log TVL × log age (+0.048 / +0.247), log age squared (+0.068 / +2.250), momentum × log TVL (+0.036 / −0.002), ridge λ=10 (+0.052 / +0.112), OLS+Huber ensemble (+0.004 / +0.006). Dropping the CEX rows from training was tested but not adopted (it fails the leave-one-out tiebreak, +0.002).

**What changed vs v3.** v3 fitted plain OLS on log market cap with log TVL, shrunk category offsets, log age, chain count and 7d momentum. v7 keeps the fitted-model idea but replaces OLS with a Huber-robust line — eight protocols sit 4+ log units off the line and drag least squares around — and drops the age, chain-count and momentum terms, because each of them made held-out error worse in both validations on this snapshot. The honest result is a smaller, sturdier model: on the same validations the v3-style specification scores 5-fold MALE 1.666 and time-split MALE 1.476, against v7's 1.596 and 1.310.

**Limits, stated plainly.** Market cap is only weakly predictable from this snapshot: the held-out R² is 0.15–0.28 and the typical error is a factor of about five. The model cannot see fees, users, or a team's plans, and it does not predict whether or when a token is issued. The ranking is the signal; the band is the honesty.

---

<sub>Entered on [make.fun](https://make.fun/?ref=2qd39n6s&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
