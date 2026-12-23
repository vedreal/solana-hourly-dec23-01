// Honest offline backtest of main.ts's logic on the kit dev bars.
// Usage: node backtest.mjs <kit-dataset-bars-dir>
// Model: decisions on a close fill at the next bar's open; sells fill first and
// fund buys one bar later (as in the harness); 10bps fee + 5bps slippage per
// fill; positions flattened at the final close. Rolling 72h cold-start windows
// (the final phase length) every 8h, plus the full dev window, vs buy-and-hold.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) { console.error('usage: node backtest.mjs <bars-dir>'); process.exit(1); }
const SYMS = ['FARTCOIN', 'JITOSOL', 'POPCAT', 'RAY', 'SOL', 'WETH', 'WIF'];
const rows = {};
for (const s of SYMS) {
  rows[s] = gunzipSync(readFileSync(join(dir, `${s}.ndjson.gz`))).toString().trim().split('\n').map((l) => JSON.parse(l));
}
const ts = rows[SYMS[0]].map((r) => r.t).filter((t) => SYMS.every((s) => rows[s].some((r) => r.t === t)));
const O = {}, C = {};
for (const s of SYMS) {
  const m = new Map(rows[s].map((r) => [r.t, r]));
  O[s] = ts.map((t) => Number(m.get(t).o));
  C[s] = ts.map((t) => Number(m.get(t).c));
}
const FEE = 0.0015;
const LOOKBACKS = [3, 9], TOP_N = 2, EVERY = 4, FIRST = 3, GATE = 0.1, KEEP = -0.3, W = 0.25;

function score(s, start, i) {
  const parts = [];
  for (const L of LOOKBACKS) {
    if (i < L) continue;
    const rets = [];
    for (let j = i - L + 1; j <= i; j++) rets.push(Math.log(C[s][start + j] / C[s][start + j - 1]));
    const mean = rets.reduce((a, r) => a + r, 0) / rets.length;
    const sd = Math.sqrt(rets.reduce((a, r) => a + (r - mean) ** 2, 0) / rets.length);
    parts.push(Math.log(C[s][start + i] / C[s][start + i - L]) / (sd * Math.sqrt(L) + 1e-9));
  }
  return parts.length ? parts.reduce((a, p) => a + p, 0) / parts.length : null;
}

function run(start, length) {
  let cash = 10000, trades = 0, peak = 10000, mdd = 0, pending = null;
  const qty = {};
  const equity = (i) => cash + Object.keys(qty).reduce((a, s) => a + qty[s] * C[s][start + i], 0);
  for (let i = 0; i < length; i++) {
    if (pending && i > 0) {
      let [sells, buys] = pending; pending = null;
      for (const s of sells) if (qty[s]) { cash += qty[s] * O[s][start + i] * (1 - FEE); delete qty[s]; trades++; }
      if (sells.length && buys.length) { pending = [[], buys]; buys = []; }
      const eq = cash + Object.keys(qty).reduce((a, s) => a + qty[s] * O[s][start + i], 0);
      for (const [s, w] of buys) {
        const spend = Math.min(cash, w * eq);
        if (spend > 1) { qty[s] = (qty[s] || 0) + (spend * (1 - FEE)) / O[s][start + i]; cash -= spend; trades++; }
      }
    }
    const eq = equity(i); peak = Math.max(peak, eq); mdd = Math.max(mdd, 1 - eq / peak);
    if (i >= length - 1) break;
    if (!(i >= FIRST && (i - FIRST) % EVERY === 0)) continue;
    const scored = SYMS.map((s) => ({ s, v: score(s, start, i) })).filter((x) => x.v !== null).sort((a, b) => b.v - a.v);
    const want = scored.slice(0, TOP_N).filter((x) => x.v > GATE).map((x) => x.s);
    for (const s of Object.keys(qty)) {
      if (want.includes(s) || want.length >= TOP_N + 1) continue;
      const rank = scored.findIndex((x) => x.s === s);
      if (rank >= 0 && rank < TOP_N + 1 && scored[rank].v > KEEP) want.push(s);
    }
    const sells = Object.keys(qty).filter((s) => !want.includes(s));
    const buys = want.filter((s) => !qty[s]).map((s) => [s, W]);
    if (!sells.length) {
      for (const s of want) {
        if (qty[s] && qty[s] * C[s][start + i] < (W - 0.05) * eq && cash > 0.04 * eq) {
          buys.push([s, W - (qty[s] * C[s][start + i]) / eq]);
        }
      }
    }
    pending = [sells, buys];
  }
  const eq = cash + Object.keys(qty).reduce((a, s) => a + qty[s] * C[s][start + length - 1] * (1 - FEE), 0);
  return { pnl: eq - 10000, trades: trades + Object.keys(qty).length, mdd };
}

const bh = (start, length) =>
  SYMS.reduce((a, s) => a + (10000 / 7) * (1 - FEE) * (C[s][start + length - 1] / O[s][start + 1]), 0) - 10000;

const starts = [];
for (let s = 0; s + 72 <= ts.length; s += 8) starts.push(s);
console.log('window start | bot PnL $ | buy-hold $ | trades | maxDD');
const diffs = [];
for (const s of starts) {
  const r = run(s, 72), b = bh(s, 72);
  diffs.push(r.pnl - b);
  console.log(`${s} | ${r.pnl.toFixed(0)} | ${b.toFixed(0)} | ${r.trades} | ${(r.mdd * 100).toFixed(1)}%`);
}
diffs.sort((a, b) => a - b);
console.log(`72h windows: median margin $${diffs[Math.floor(diffs.length / 2)].toFixed(0)}, wins ${diffs.filter((d) => d > 0).length}/${diffs.length}`);
const full = run(0, ts.length);
console.log(`full ${ts.length}h: bot $${full.pnl.toFixed(0)} (${full.trades} trades, maxDD ${(full.mdd * 100).toFixed(1)}%) vs buy-hold $${bh(0, ts.length).toFixed(0)}`);
