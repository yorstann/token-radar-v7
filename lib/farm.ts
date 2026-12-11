// Farm plans: six concrete steps per candidate row, derived from the protocol's
// own record (category, cheapest chain, TVL, age) and nothing else. No protocol
// name is ever special-cased: the same rules write every row's plan. Every gas
// figure in a plan is the same chain's cost, so the numbers agree with each
// other; the plan's total (gas + capital at risk + active time) is printed
// with it. Shadow rows (exchanges, bridges, wrapped and staked products) get
// no farm plan at all — three steps that say so and why.

import type { SnapshotProtocol } from './model.ts';

/** One step before it is flattened to a single string. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** Flatten a step to "action. Cost: ... Time: ..." inside the gate's limits. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 597)}...`;
  if (s.length < 20) s = `${s} Keep the position open and check the protocol's own page for updates.`;
  return s;
}

/** Typical cost of one simple transaction in USD per chain (late-2026 public
 *  fee levels). Only the chains the snapshot actually lists most often are
 *  named; anything else falls back to $0.25, the middle of the cheap-chain
 *  range. The plan always uses the protocol's cheapest chain on record, so
 *  the gas numbers in a plan all come from one chain and agree with each other. */
const CHAIN_GAS_USD: Record<string, number> = {
  Ethereum: 8,
  Solana: 0.01,
  Bitcoin: 1.5,
  Tron: 0.5,
  Binance: 0.15,
  Arbitrum: 0.1,
  Base: 0.05,
  Optimism: 0.1,
  Polygon: 0.05,
  Avalanche: 0.2,
  'zkSync Era': 0.1,
  Linea: 0.05,
  Scroll: 0.1,
  Sui: 0.01,
  Aptos: 0.01,
  Near: 0.01,
  Sonic: 0.05,
  Berachain: 0.05,
  Unichain: 0.05,
  Ink: 0.05,
  Mantle: 0.05,
  Mode: 0.05,
  Blast: 0.1,
  Fantom: 0.05,
  Celo: 0.02,
  xDai: 0.02,
  Cardano: 0.2,
  TON: 0.05,
  Sei: 0.02,
  'Hyperliquid L1': 0.01,
  Monad: 0.05,
  'Polygon zkEVM': 0.1,
  Starknet: 0.1,
  'Arbitrum Nova': 0.1,
  'Op_Bnb': 0.15,
  OKExChain: 0.15,
  Cronos: 0.15,
  Kava: 0.1,
  Metis: 0.05,
  Moonbeam: 0.1,
  Gnosis: 0.02,
  'Boba': 0.1,
  Fuse: 0.02,
  Canto: 0.05,
  Klaytn: 0.05,
  Harmony: 0.05,
  Aurora: 0.05,
  Evmos: 0.05,
  'ZetaChain': 0.1,
  Manta: 0.05,
  Taiko: 0.05,
  'World Chain': 0.05,
  Soneium: 0.05,
  Abstract: 0.05,
  ApeChain: 0.05,
  Gravity: 0.05,
  'Plume Mainnet': 0.05,
  Katana: 0.05,
  Hemi: 0.05,
  'X Layer': 0.05,
  MegaETH: 0.05,
  Tempo: 0.05,
  Stable: 0.05,
  Arc: 0.05,
  Plasma: 0.05,
  'Robinhood Chain': 0.05,
  'Bittensor EVM': 0.05,
  'Swellchain': 0.05,
  'Fraxtal': 0.05,
  Lisk: 0.05,
  Morph: 0.05,
  'Zircuit': 0.05,
};
const DEFAULT_GAS_USD = 0.25;

/** One transaction's gas on a chain. */
function gasFor(chain: string): number {
  return CHAIN_GAS_USD[chain] ?? DEFAULT_GAS_USD;
}

/** A gas figure as the plans print it: $8, $0.05, $0.01 — never more than two decimals. */
function gasText(gas: number): string {
  return gas >= 1 ? `$${gas}` : `$${gas.toFixed(2)}`;
}

/** The protocol's cheapest chain on record, or a neutral phrase when it names none. */
function cheapestChain(p: SnapshotProtocol): { chain: string; gas: number } {
  if (p.chains.length === 0) return { chain: 'its main chain', gas: DEFAULT_GAS_USD };
  let best = p.chains[0]!;
  for (const c of p.chains) if (gasFor(c) < gasFor(best)) best = c;
  return { chain: best, gas: gasFor(best) };
}

/** The capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols need a longer window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** Everything a plan's numbers derive from, computed once per protocol. */
interface PlanInputs {
  chain: string;
  gas: number;
  capital: number;
  hold: number;
  weeks: number;
  /** All gas the plan spends: first transaction + deposit + one weekly action per week held. */
  totalGas: number;
  /** Active time: wallet setup + deposit + weekly actions + claim + log. */
  activeHours: number;
}

function planInputs(p: SnapshotProtocol, age: number | null): PlanInputs {
  const { chain, gas } = cheapestChain(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const weeks = Math.ceil(hold / 7);
  const totalGas = gas * (2 + weeks);
  const activeMinutes = 5 + 15 + 10 * weeks + 10 + 5;
  return { chain, gas, capital, hold, weeks, totalGas, activeHours: Math.max(1, Math.round(activeMinutes / 60)) };
}

/** The plan's core action, chosen by the protocol's category. */
function coreAction(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral') || c.includes('borrow'))
    return `Lend $${capital} of USDC into ${name} on ${chain} and leave the deposit earning.`;
  if (c.includes('dex') || c.includes('leveraged farm'))
    return `Add $${capital} of liquidity to ${name}'s deepest pool on ${chain} and hold the LP position.`;
  if (c.includes('yield aggregator') || c.includes('yield'))
    return `Deposit $${capital} of USDC into ${name}'s highest-TVL vault on ${chain} and keep the shares.`;
  if (c.includes('bridge') || c.includes('canonical bridge') || c.includes('cross chain'))
    return `Bridge $${capital} of USDC into ${chain} through ${name}, then use the bridged funds in an app on that chain.`;
  if (c.includes('liquid staking') || c.includes('restak') || c.includes('staking'))
    return `Stake $${capital} of the chain's native asset through ${name} and keep the receipt token.`;
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('options'))
    return `Deposit $${capital} of USDC as collateral on ${name} and open one small hedged position.`;
  if (c.includes('rwa') || c.includes('real world'))
    return `Mint $${capital} of ${name}'s yield-bearing asset on ${chain} and hold it.`;
  if (c.includes('stable'))
    return `Mint $${capital} of the stable asset through ${name} on ${chain} and hold it.`;
  if (c.includes('curator') || c.includes('allocator') || c.includes('vault'))
    return `Allocate $${capital} into a ${name} vault on ${chain} and keep the vault shares.`;
  if (c.includes('prediction'))
    return `Fund ${name} with $${capital} and take one small position in an open market.`;
  if (c.includes('insurance'))
    return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy active.`;
  if (c.includes('cex') || c.includes('exchange'))
    return `Trade $${capital} of volume a week on ${name} and keep the balance on the venue.`;
  if (c.includes('launchpad'))
    return `Stake $${capital} through ${name}'s launch pool on ${chain} and join one sale.`;
  if (c.includes('payment'))
    return `Route $${capital} of payments through ${name} on ${chain} over the month.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/** The weekly qualifying action, again by category. */
function weeklyAction(p: SnapshotProtocol): string {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('dex') || c.includes('perpetual') || c.includes('derivative'))
    return `Make one small swap or trade each week so the wallet stays active.`;
  if (c.includes('lend') || c.includes('cdp'))
    return `Adjust the position once a week: add a little collateral or repay a little debt.`;
  if (c.includes('bridge'))
    return `Bridge a small amount each week rather than everything at once.`;
  if (c.includes('prediction'))
    return `Settle one market a week and keep the tickets as the record.`;
  if (c.includes('cex'))
    return `Place one trade a week and withdraw nothing until the window ends.`;
  return `Do one qualifying action each week: a deposit, a borrow, a swap or a vote.`;
}

/**
 * A protocol's farm plan. Candidates get six steps on their cheapest chain,
 * every gas figure the same chain's cost, and a hold window from their age.
 * Shadow rows get three steps and no plan at all: no new token launch is
 * expected from them, so there is nothing to deposit for.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null, shadow: boolean): FarmStep[] {
  if (shadow) {
    return [
      {
        text: `No farm plan: ${p.name} is an exchange, bridge or wrapped/staked product, so no new token launch is expected from it — do not deposit here to farm a launch.`,
        cost: 'nothing to spend',
        time: '2 minutes',
      },
      {
        text: `If you already use ${p.name} for its own purpose, keep using it normally; that activity is not a launch farm and earns no launch allocation.`,
        cost: 'nothing extra',
        time: 'no extra time',
      },
      {
        text: `Never pay for 'early access', a presale slot or a token claim for ${p.name}: no program is announced, and paid claims are a common scam.`,
        cost: 'nothing — never pay to claim',
        time: '2 minutes',
      },
    ];
  }
  const inp = planInputs(p, age);
  const g = gasText(inp.gas);
  return [
    {
      text: `Set up a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.`,
      cost: `about ${g} of gas for the first transaction`,
      time: '5 minutes',
    },
    {
      text: coreAction(p, inp.capital, inp.chain),
      cost: `$${inp.capital} of capital and about ${g} of gas`,
      time: '15 minutes to set up',
    },
    {
      text: weeklyAction(p),
      cost: `about ${g} of gas a week`,
      time: '10 minutes a week',
    },
    {
      text: `Hold the position for at least ${inp.hold} days. This assumes the protocol snapshots activity more than once — no points program is announced, so treat the deposit as a normal position, not a promised airdrop.`,
      cost: `the $${inp.capital} stays in the position`,
      time: `${inp.hold} days`,
    },
    {
      text: `Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.`,
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: `Write the wallet, the dates and every transaction hash in a farm log so you can repeat the position or unwind it cleanly.`,
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ];
}

/** One-line cost summary for a plan, or the no-plan line for a shadow row. */
export function farmTotal(p: SnapshotProtocol, age: number | null, shadow: boolean): string {
  if (shadow) return 'No farm plan — no launch expected';
  const inp = planInputs(p, age);
  return `Total ≈ ${gasText(inp.totalGas)} gas + $${inp.capital} capital at risk · ~${inp.activeHours} h active over ${inp.hold} days`;
}

/** The compact cost the board's Cost column shows. */
export function farmCost(p: SnapshotProtocol, age: number | null, shadow: boolean): string {
  if (shadow) return 'no plan';
  const inp = planInputs(p, age);
  return `≈${gasText(inp.totalGas)} gas · $${inp.capital}`;
}
