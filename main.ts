// Settled-launch rider for the pump.fun replay (agent-fun/replay/v2).
//
// Idea, in one line: buy a coin once it is 2-10 slots old, only when the
// creator's own buy in the create slot was at most 1.5 SOL and the curve
// already holds at least 1 SOL of real reserve; then take a small quick
// profit (+8%), give losers room to recover (a -20% stop, 40-slot hold),
// and trail the ones that pop right after entry.
//
// Why this shape - each piece was measured on the dev window, sweeping one
// knob at a time against the local replay engine and keeping only flat,
// multi-key-robust regions:
// - The creator's create-slot buy is the strongest early signal. Coins
//   whose creator bought over 2.5 SOL there lose heavily (the creator
//   loads up, then dumps on followers); the 0.9-1.0 SOL cluster is the
//   worst single bucket. At 1.5 SOL and below the same entry is solidly
//   profitable, and 1.2-1.8 SOL all score about the same.
// - Buying in the first 0-1 slots loses: the fill lands on the launch
//   spike, which peaks within ~2 slots of the reserve crossing and then
//   fades. Waiting until age 2-10 lets the frenzy settle and the early
//   tape form; age 2 with a 10-slot window is the sweet spot, and later
//   entries decay fast.
// - No cap on distinct buyers: coins with many early buyers are the good
//   ones, and capping them (as a plain sniper does) throws away the best
//   entries. Likewise buying a 30% dip keeps falling, and late momentum
//   is flat to negative on this data, so neither is used.
// - Exits: a small take-profit with a wide stop and a 40-slot hold wins
//   because losers often recover inside 40 slots while winners pay
//   quickly; a trailing stop (arm +5%, trail 10%) catches the ones that
//   pop then fade. Creator-sell and big-sell exits were tested and
//   removed - they cost money on the dev window.
// - Stakes are cap-sized (at most 1% of the real reserve, up to 0.5 SOL),
//   so every buy is at least 0.01 SOL and counts toward the 20-coin bar,
//   while the 105k-lamport tx fee stays a small share of each order.
//
// Everything is a pure function of the batches the harness sends: no clock,
// no randomness, no I/O. Iteration is over insertion-ordered maps fed by
// the batch stream, so two runs on the same data produce identical orders.
//
// Entry for make.fun's "Pump.fun 6H Paper Bot Sprint: Free Entry, Top 3 Win"
// bounty. Paper money only; no real funds are traded.

import { runBot, type Batch, type Bot, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Slots since CreateEvent: entry only inside this window. */
  minAge: number;
  maxAge: number;
  /** Real SOL reserve at entry, at least this (the buy cap is 1% of it). */
  minRealSol: number;
  /** Real SOL reserve at entry, at most this. */
  maxRealSol: number;
  /** Distinct non-creator buyers seen before entry, at least this. */
  minBuyers: number;
  /** Distinct non-creator buyers seen before entry, at most this. */
  maxBuyers: number;
  /** Creator's own buys in the create slot (SOL): entry only inside this window. */
  minDevBuy: number;
  maxDevBuy: number;
  /** Largest single buyer's share of buy SOL, at most this. */
  maxBuyerShare: number;
  /** First buy (SOL). */
  stakeSol: number;
  /** Smallest buy worth sending (tx fee is 105k lamports per order). */
  minBuySol: number;
  /** Slippage allowed on buys (bps); sells always go out wide open. */
  buySlipBps: number;
  /** Exit when liquidation value falls to cost * (1 - stopLoss). */
  stopLoss: number;
  /** Exit when liquidation value reaches cost * (1 + takeProfit). 0 = off. */
  takeProfit: number;
  /** Trailing stop arms once value reaches cost * (1 + trailArm). */
  trailArm: number;
  /** ...then exit when value falls to peak * (1 - trail). */
  trail: number;
  /** Exit after holding this many slots regardless. */
  maxHold: number;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
  /** Exit at once when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Exit at once on any single recorded sell of at least this many SOL. */
  bigSellSol: number;
  /** Most entries per coin over the run. */
  maxEntries: number;
  /** Slots to wait after an exit before the same coin may be bought again. */
  cooldown: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 2,
  maxAge: 10,
  minRealSol: 1,
  maxRealSol: 1000,
  minBuyers: 0,
  maxBuyers: 100,
  minDevBuy: 0,
  maxDevBuy: 1.5,
  maxBuyerShare: 0.8,
  stakeSol: 0.5,
  minBuySol: 0.005,
  buySlipBps: 10000,
  stopLoss: 0.2,
  takeProfit: 0.08,
  trailArm: 0.05,
  trail: 0.1,
  maxHold: 40,
  staleSlots: 600,
  exitOnDevSell: false,
  bigSellSol: 1000000,
  maxEntries: 1,
  cooldown: 300,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
}

interface Coin {
  created: number | null;
  creator: string | null;
  trades: Trade[];
  entries: number;
  lastExit: number;
  lastTradeSlot: number;
  devSold: boolean;
  /** Creator's buys in the create slot (SOL). */
  devBuy: number;
}

interface Held {
  opened: number;
  peakValue: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();

  const coinOf = (mint: Pubkey): Coin => {
    let c = coins.get(mint);
    if (c === undefined) {
      c = { created: null, creator: null, trades: [], entries: 0, lastExit: -1e12, lastTradeSlot: -1, devSold: false, devBuy: 0 };
      coins.set(mint, c);
    }
    return c;
  };

  /** Liquidation value of `tokens` against the latest reserves, curve fees deducted. */
  const valueOf = (state: BotState, mint: Pubkey, tokens: bigint): number => {
    const curve = state.curves.get(mint);
    if (curve === undefined) return 0;
    const vq = Number(curve.virtual_quote_reserves);
    const vt = Number(curve.virtual_token_reserves);
    const t = Number(tokens);
    if (vt + t === 0) return 0;
    const raw = (t * vq) / (vt + t) / LAMPORTS;
    const tx = Number(state.txFeeLamports()) / LAMPORTS;
    return raw * (1 - CURVE_FEE) - tx;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      const devSoldNow = new Set<Pubkey>();
      const bigSellNow = new Set<Pubkey>();

      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const c = coinOf(e.mint);
          c.created = e.slot;
          c.creator = e.user;
        } else if (e.event === 'TradeEvent') {
          const c = coinOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          c.trades.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user });
          if (c.trades.length > 96) c.trades.splice(0, c.trades.length - 96);
          c.lastTradeSlot = e.slot;
          traded.add(e.mint);
          if (e.is_buy && c.creator !== null && e.user === c.creator && c.created !== null && e.slot === c.created) c.devBuy += sol;
          if (!e.is_buy && c.creator !== null && e.user === c.creator) {
            c.devSold = true;
            devSoldNow.add(e.mint);
          }
          if (!e.is_buy && sol >= p.bigSellSol) bigSellNow.add(e.mint);
        }
      }

      const sellPending = new Set<Pubkey>();
      const buyPending = new Set<Pubkey>();
      for (const po of state.pending.values()) {
        if (po.order.side === 'sell') sellPending.add(po.order.mint);
        else buyPending.add(po.order.mint);
      }
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // 1. Exits on held positions, in first-held order (deterministic).
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!sellPending.has(mint) && !buyPending.has(mint)) {
            held.delete(mint);
            coinOf(mint).lastExit = now;
          }
          continue;
        }
        if (curve === undefined || curve.complete) continue;
        if (sellPending.has(mint)) continue;
        const value = valueOf(state, mint, pos.token_amount);
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        const c = coinOf(mint);
        let exit = false;
        if (value <= cost * (1 - p.stopLoss)) exit = true;
        else if (p.takeProfit > 0 && value >= cost * (1 + p.takeProfit)) exit = true;
        else if (h.peakValue >= cost * (1 + p.trailArm) && value <= h.peakValue * (1 - p.trail)) exit = true;
        else if (now - h.opened > p.maxHold) exit = true;
        else if (now - c.lastTradeSlot > p.staleSlots) exit = true;
        else if (p.exitOnDevSell && devSoldNow.has(mint)) exit = true;
        else if (bigSellNow.has(mint)) exit = true;
        if (!exit) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // 2. Entries on coins that traded this batch.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      for (const mint of traded) {
        if (orders.length >= cap) break;
        if (slotsLeft <= 0) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (held.has(mint) || buyPending.has(mint) || sellPending.has(mint)) continue;
        const c = coinOf(mint);
        if (c.entries >= p.maxEntries || now - c.lastExit < p.cooldown) continue;
        if (c.created === null || now - c.created < p.minAge || now - c.created > p.maxAge) continue;
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        if (rqSol < p.minRealSol || rqSol > p.maxRealSol) continue;
        if (c.devSold) continue;
        if (c.devBuy < p.minDevBuy || c.devBuy > p.maxDevBuy) continue;
        let buySol = 0;
        const byUser = new Map<string, number>();
        for (const tr of c.trades) {
          if (tr.buy) {
            buySol += tr.sol;
            if (tr.user !== c.creator) byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol);
          }
        }
        if (byUser.size < p.minBuyers || byUser.size > p.maxBuyers) continue;
        let top = 0;
        for (const v of byUser.values()) if (v > top) top = v;
        if (buySol > 0 && top > p.maxBuyerShare * buySol) continue;
        const capSol = Number(state.maxBuyLamports(mint)) / LAMPORTS;
        let amount = Math.min(p.stakeSol, capSol, free - tx);
        if (amount < p.minBuySol) continue;
        orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        held.set(mint, { opened: now, peakValue: 0 });
        c.entries++;
        slotsLeft--;
      }
      return orders;
    },
  };
}

await runBot(createStrategy(DEFAULT_PARAMS));
