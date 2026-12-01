// BTC one-minute pullback scalper for agent-fun/bars-replay/v1.
// Trend: EMA(fast) above EMA(slow). Entry: a closed bar below the fast EMA inside that trend,
// guarded against chasing (short momentum, RSI-style ratio) and dead markets (range filter).
// Position: one aggregate harness position split into internal lots, each with its own
// stop / target / trailing take-profit / time exit. All bookkeeping follows confirmed fills.
import type { BarsState, Batch, Bar, Bot, OrderInput } from './vendor/makefun-bars.ts';

export interface Config {
  emaFast: number;
  emaSlow: number;
  warmBars: number;      // closes seen before the first entry (the race has no warm-up)
  entryMode: 'pullback' | 'breakout'; // buy a dip below the fast EMA, or a close above the prior high
  breakoutBars: number;  // breakout: prior closes whose high the close must clear
  rangeBars: number;     // bars for the volatility range filter
  minRangeBps: number;   // skip entries when the market is too flat to pay the round trip
  trendBps: number;      // fast EMA must sit this far above the slow EMA
  momBars: number;       // short momentum lookback
  maxMomBps: number;     // do not chase a jump larger than this
  maxRsi: number;
  stopBps: number;       // per-lot hard stop
  targetBps: number;     // per-lot take profit
  trailArmBps: number;   // trailing take-profit arms after this peak gain
  trailGapBps: number;   // ... and fires on this pullback from the lot's high
  maxHold: number;       // bars
  lotQuote: bigint;      // quote units per lot
  maxLots: number;
  entryGap: number;      // minimum bars between two entries
  paceBars: number;      // want one filled trade per this many bars; behind pace, the trend filter relaxes (0 = off)
  maxImpactBps: bigint;
  haltDrawdownPct: bigint; // portfolio drawdown that halts trading and flattens
  buySlipBps: number;
  sellSlipBps: number;
}

export const DEFAULTS: Config = {
  emaFast: 8,
  emaSlow: 48,
  warmBars: 48,
  entryMode: 'breakout',
  breakoutBars: 20,
  rangeBars: 45,
  minRangeBps: 28,
  trendBps: 4,
  momBars: 4,
  maxMomBps: 50,
  maxRsi: 85,
  stopBps: 90,
  targetBps: 60,
  trailArmBps: 30,
  trailGapBps: 12,
  maxHold: 40,
  lotQuote: 200_000_000n,
  maxLots: 4,
  entryGap: 3,
  paceBars: 12,
  maxImpactBps: 10n,
  haltDrawdownPct: 15n,
  buySlipBps: 60,
  sellSlipBps: 150,
};

const MIN_BUY = 100_000_000n; // the race's minimum buy, 100 USDC

interface Lot { qty: bigint; cost: bigint; openedSeq: number; high: number; exiting: boolean }

export function createStrategy(cfg: Config): Bot {
  const lots: Lot[] = [];
  const closes: number[] = [];
  let emaF = 0, emaS = 0, upAvg = 0, downAvg = 0;
  let peak = 0n;
  let halted = false;
  let lastEntrySeq = -1_000_000;
  let filled = 0;      // our own filled orders (the guardrail's trade count)
  let firstSeq = -1;   // first batch seen
  // Sells in flight: client id -> the lot it closes (null = the whole position).
  const pending = new Map<string, Lot | null>();

  function updateIndicators(c: number): void {
    const prev = closes.length ? closes[closes.length - 1] : c;
    const d = c - prev;
    upAvg += (Math.max(d, 0) - upAvg) / 7;
    downAvg += (Math.max(-d, 0) - downAvg) / 7;
    emaF = emaF === 0 ? c : emaF + (2 / (cfg.emaFast + 1)) * (c - emaF);
    emaS = emaS === 0 ? c : emaS + (2 / (cfg.emaSlow + 1)) * (c - emaS);
    closes.push(c);
    if (closes.length > 400) closes.shift();
  }

  function applyFills(batch: Batch, symbol: string, c: number): void {
    for (const f of batch.fills) {
      if (f.symbol !== symbol || f.status !== 'filled') continue;
      if (!f.client_id.startsWith('_')) filled++;
      if (f.side === 'buy') {
        lots.push({
          qty: BigInt(f.qty),
          cost: BigInt(f.notional_quote_units) + BigInt(f.fee_quote_units),
          openedSeq: batch.seq,
          high: c,
          exiting: false,
        });
      } else if (pending.has(f.client_id)) {
        const lot = pending.get(f.client_id)!;
        if (lot === null) lots.length = 0;
        else {
          const i = lots.indexOf(lot);
          if (i >= 0) lots.splice(i, 1);
        }
      }
    }
    // Every order is answered in the very next batch: nothing stays in flight past it.
    // A rejected sell leaves its lot flagged `exiting`, so it is retried on this bar.
    pending.clear();
  }

  function sellAll(state: BarsState, symbol: string, qty: bigint): OrderInput[] {
    const id = state.clientId();
    pending.set(id, null);
    return [{ side: 'sell', symbol, client_id: id, qty, max_slippage_bps: cfg.sellSlipBps }];
  }

  function decide(state: BarsState, batch: Batch, symbol: string, bar: Bar): OrderInput[] {
    const c = Number(bar.c);
    const heldQty = state.positions.get(symbol)?.qty ?? 0n;

    // Reconcile: no position means no lots (after a full flatten, say).
    if (heldQty === 0n) lots.length = 0;

    if (state.equity > peak) peak = state.equity;
    if (peak > 0n && state.equity * 100n < peak * (100n - cfg.haltDrawdownPct)) halted = true;
    if (state.warmingUp) return [];

    if (halted) return heldQty > 0n ? sellAll(state, symbol, heldQty) : [];

    // Exit checks, lot by lot.
    for (const lot of lots) {
      if (c > lot.high) lot.high = c;
      const value = Number(state.value(symbol, lot.qty));
      const cost = Number(lot.cost);
      const retBps = (value / cost - 1) * 10_000;
      const peakBps = ((value * lot.high) / c / cost - 1) * 10_000;
      const offHighBps = (1 - c / lot.high) * 10_000;
      if (retBps <= -cfg.stopBps || retBps >= cfg.targetBps ||
          (peakBps >= cfg.trailArmBps && offHighBps >= cfg.trailGapBps) ||
          batch.seq - lot.openedSeq >= cfg.maxHold) lot.exiting = true;
    }
    const exiting = lots.filter((l) => l.exiting);
    if (exiting.length > 0 && heldQty > 0n) {
      const minimum = BigInt(state.hello.fees.min_notional_quote_units);
      const booked = lots.reduce((s, l) => s + l.qty, 0n);
      // Bookkeeping out of step with the account, or a lot too small to sell on its own
      // (a sell must be worth the minimum unless it empties the position): close everything.
      if (booked !== heldQty || exiting.some((l) => state.value(symbol, l.qty) < minimum)) {
        return sellAll(state, symbol, heldQty);
      }
      // One sell per exiting lot; each lot's order is its own trade.
      const orders: OrderInput[] = [];
      for (const lot of exiting.slice(0, state.hello.caps.max_orders_per_bar)) {
        const id = state.clientId();
        pending.set(id, lot);
        orders.push({ side: 'sell', symbol, client_id: id, qty: lot.qty, max_slippage_bps: cfg.sellSlipBps });
      }
      return orders;
    }

    // Entry.
    if (lots.length >= cfg.maxLots || closes.length <= Math.max(cfg.warmBars, cfg.momBars)) return [];
    if (heldQty > 0n && lots.length === 0) return []; // untracked position: wait for it to clear
    if (batch.seq - lastEntrySeq < cfg.entryGap) return [];
    const window = closes.slice(-cfg.rangeBars);
    const rangeBps = (Math.max(...window) / Math.min(...window) - 1) * 10_000;
    const momBps = (c / closes[closes.length - 1 - cfg.momBars] - 1) * 10_000;
    const rsi = upAvg + downAvg > 0 ? (100 * upAvg) / (upAvg + downAvg) : 50;
    const trendUp = (emaF / emaS - 1) * 10_000 > cfg.trendBps;
    const trigger = cfg.entryMode === 'pullback'
      ? c < emaF
      : c > Math.max(...closes.slice(-1 - cfg.breakoutBars, -1));
    const behind = cfg.paceBars > 0 && filled * cfg.paceBars < batch.seq - firstSeq - cfg.warmBars;
    if (!(trendUp || behind) || !trigger || rangeBps < cfg.minRangeBps || momBps > cfg.maxMomBps || rsi > cfg.maxRsi) return [];

    let spend = cfg.lotQuote;
    if (spend > state.cash) spend = state.cash;
    const room = state.weightRoom(symbol);
    if (spend > room) spend = room;
    const minimum = BigInt(state.hello.fees.min_notional_quote_units);
    if (spend < MIN_BUY || spend < minimum) return [];
    if (bar.c_depth.some((d) => BigInt(d) <= 0n)) return [];
    const impact = state.impactBps(symbol, spend);
    if (impact === null || impact > cfg.maxImpactBps) return [];
    lastEntrySeq = batch.seq;
    return [{ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: cfg.buySlipBps }];
  }

  return {
    onBatch(state, batch): OrderInput[] {
      const symbol = state.hello.symbols[0].symbol;
      const bar = batch.bars.find((b) => b.symbol === symbol);
      if (firstSeq < 0) firstSeq = batch.seq;
      const c = bar ? Number(bar.c) : Number(state.close(symbol) ?? 0n);
      applyFills(batch, symbol, c);
      if (!bar) return []; // no bar this minute: book fills, place nothing
      updateIndicators(c);
      return decide(state, batch, symbol, bar);
    },
  };
}
