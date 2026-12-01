// Development-only approximate replay of the bars market model (contracts/bars-protocol.ts header
// formulas) for parameter sweeps. Not imported by the bot; official numbers come from grade-local.
// Usage: node tests/sim.ts <kit dir> [sweep]
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { BarsState, type Bar, type Batch, type Fill, type Hello } from '../vendor/makefun-bars.ts';
import { createStrategy, DEFAULTS, type Config } from '../strategy.ts';

const kit = process.argv[2];
const rawBars: Bar[] = gunzipSync(readFileSync(`${kit}/dataset/bars/CBBTC.ndjson.gz`)).toString('utf8')
  .trim().split('\n').map((l) => { const b = JSON.parse(l); return { symbol: 'CBBTC', t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: null, o_depth: b.o_depth, c_depth: b.c_depth }; });

const hello: Hello = {
  type: 'hello', protocol: 'agent-fun/bars-replay/v1', seed: '1',
  symbols: [{ symbol: 'CBBTC', mint: 'x', price_scale: 5, qty_scale: 8 }],
  capital: { quote: 'USDC', quote_scale: 6, quote_units: '1000000000' },
  bar_interval: '1m', first_close_ms: rawBars[0].t,
  caps: { max_open_positions: 1, max_orders_per_bar: 16, max_weight_bps: 10000, shorts: false, leverage: false },
  fees: { fee_bps: 4, slippage_bps: 2, min_notional_quote_units: '100000000' }, latency_bars: 1,
};
const QS = 10n ** 8n, PS = 10n ** 5n, US = 10n ** 6n;
const val = (qty: bigint, price: bigint) => (qty * price * US) / (QS * PS);

export interface Result { pnl: number; trades: number; dd: number; fees: number; blocks: number[] }

export function simulate(cfg: Config, bars: Bar[] = rawBars): Result {
  const bot = createStrategy(cfg);
  const state = new BarsState(hello);
  let cash = 1_000_000_000n, qty = 0n, cost = 0n, trades = 0, fees = 0n;
  let pendingOrders: ReturnType<BarsState['toOrders']> = [];
  let peak = 1_000_000_000n, dd = 0;
  const blockStart: bigint[] = [];
  const blocks: number[] = [];
  for (let k = 0; k < bars.length; k++) {
    const bar = bars[k];
    const open = BigInt(bar.o), D = BigInt(bar.o_depth[0]);
    const lastClose = k > 0 ? BigInt(bars[k - 1].c) : open;
    const fills: Fill[] = [];
    let used = 0n; // notional already traded at this open (pool moved)
    for (const o of pendingOrders) {
      const base = { client_id: o.client_id, symbol: 'CBBTC', side: o.side, decided_bar: k - 1, fill_bar: k } as const;
      const rej = (reason: Fill['reason']) => fills.push({ ...base, status: 'rejected', reason, price: '0', qty: '0', notional_quote_units: '0', fee_quote_units: '0' });
      if (o.side === 'buy') {
        const n = BigInt(o.notional_quote_units);
        if (n > cash) { rej('insufficient_cash'); continue; }
        const spend = (n * 9996n) / 10000n;
        const a = used + spend;
        const price = (open * 10002n * (D + a)) / (10000n * D);
        if (price * 10000n > lastClose * BigInt(10000 + o.max_slippage_bps)) { rej('max_slippage'); continue; }
        const q = (spend * QS * PS) / (price * US);
        used = a; cash -= n; qty += q; cost += n; fees += n - spend; trades++;
        fills.push({ ...base, status: 'filled', reason: null, price: price.toString(), qty: q.toString(), notional_quote_units: n.toString(), fee_quote_units: (n - spend).toString() });
      } else {
        const q = BigInt(o.qty);
        if (q > qty) { rej('insufficient_position'); continue; }
        const a = val(q, open);
        let price = (open * 9998n * D) / (10000n * (D + a));
        if (price < 1n) price = 1n;
        if (price * 10000n < lastClose * BigInt(10000 - o.max_slippage_bps)) { rej('max_slippage'); continue; }
        const gross = val(q, price), proceeds = (gross * 9996n) / 10000n;
        cash += proceeds; fees += gross - proceeds; qty -= q; trades++;
        cost = qty === 0n ? 0n : cost;
        fills.push({ ...base, status: 'filled', reason: null, price: price.toString(), qty: q.toString(), notional_quote_units: gross.toString(), fee_quote_units: (gross - proceeds).toString() });
      }
    }
    const c = BigInt(bar.c);
    const equity = cash + val(qty, c);
    if (k % 240 === 0) blockStart.push(equity);
    if (equity > peak) peak = equity;
    const d = Number(peak - equity) / Number(peak);
    if (d > dd) dd = d;
    const batch: Batch = {
      type: 'batch', seq: k, t: bar.t, bars: [bar], fills,
      account: { cash_quote_units: cash.toString(), positions: qty > 0n ? [{ symbol: 'CBBTC', qty: qty.toString(), cost_quote_units: cost.toString() }] : [], equity_quote_units: equity.toString() },
    };
    state.applyBatch(batch);
    const out = bot.onBatch(state, batch) as never;
    pendingOrders = k === bars.length - 1 ? [] : state.toOrders(out);
    state.recordOrders(pendingOrders);
    if (k % 240 === 239 || k === bars.length - 1) blocks.push(Number(equity - blockStart[blockStart.length - 1]) / 1e6);
  }
  // Final flatten at the last close against its c_depth.
  const last = bars[bars.length - 1];
  if (qty > 0n) {
    const c = BigInt(last.c), D = BigInt(last.c_depth[0]);
    const price = (c * 9998n * D) / (10000n * (D + val(qty, c)));
    const gross = val(qty, price), proceeds = (gross * 9996n) / 10000n;
    cash += proceeds; fees += gross - proceeds;
  }
  return { pnl: Number(cash - 1_000_000_000n) / 1e6, trades, dd, fees: Number(fees) / 1e6, blocks };
}

function fmt(r: Result): string {
  return `pnl ${r.pnl.toFixed(3)} trades ${r.trades} dd ${(r.dd * 100).toFixed(2)}% fees ${r.fees.toFixed(2)} blocks [${r.blocks.map((b) => b.toFixed(1)).join(' ')}]`;
}

// Race-like evaluation: cold-start runs on 240-bar slices (every 120 bars), as the race has no warm-up.
export function slices(cfg: Config): { pnl: number[]; trades: number[] } {
  const pnl: number[] = [], trades: number[] = [];
  for (let s = 0; s + 240 <= rawBars.length; s += 120) {
    const r = simulate(cfg, rawBars.slice(s, s + 240));
    pnl.push(r.pnl); trades.push(r.trades);
  }
  return { pnl, trades };
}
const fmtS = (s: { pnl: number[]; trades: number[] }) =>
  `slices sum ${s.pnl.reduce((a, b) => a + b, 0).toFixed(1)} pos ${s.pnl.filter((x) => x > 0).length}/${s.pnl.length} minTrades ${Math.min(...s.trades)} pnl [${s.pnl.map((x) => x.toFixed(1)).join(' ')}] trades [${s.trades.join(' ')}]`;

if (process.argv[3] !== 'sweep') {
  console.log(fmt(simulate(DEFAULTS)));
  console.log(fmtS(slices(DEFAULTS)));
} else {
  const rows: { cfg: Partial<Config>; r: Result; s: ReturnType<typeof slices>; score: number }[] = [];
  const modes: [Config['entryMode'], number][] = [['pullback', 0], ['breakout', 10], ['breakout', 20], ['breakout', 40]];
  for (const [entryMode, breakoutBars] of modes)
  for (const [emaFast, emaSlow] of [[8, 48], [8, 96], [21, 96]])
    for (const paceBars of [0, 8, 12])
      for (const maxLots of [4, 6])
        for (const stopBps of [50, 80])
          for (const trailArmBps of [25, 40])
            for (const trailGapBps of [8, 12, 20, 30])
              for (const maxHold of [64, 120])
                for (const entryGap of [1, 5]) {
                  const p = { entryMode, breakoutBars, emaFast, emaSlow, warmBars: 30, paceBars, maxLots, lotQuote: 125_000_000n, stopBps, trailArmBps, trailGapBps, maxHold, entryGap, targetBps: 150 };
                  const cfg = { ...DEFAULTS, ...p };
                  const r = simulate(cfg);
                  if (r.pnl <= -5) continue;
                  const s = slices(cfg);
                  const score = s.pnl.reduce((a, b) => a + b, 0) / s.pnl.length;
                  rows.push({ cfg: p, r, s, score });
                }
  const minT = Number(process.argv[4] ?? 24);
  const ok = rows.filter((x) => Math.min(...x.s.trades) >= minT);
  ok.sort((a, b) => b.score - a.score);
  for (const { cfg, r, s } of ok.slice(0, 30)) console.log(JSON.stringify(cfg, (_k, v) => typeof v === 'bigint' ? Number(v) : v), '\n  ', fmt(r), '\n  ', fmtS(s));
  console.log('dev-positive', rows.length, 'with >=24 trades in every slice', ok.length);
}
