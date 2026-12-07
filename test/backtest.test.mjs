import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sma, maxDrawdown, runBacktest, smaCrossoverSignal, dipBuyerSignal, buyAndHold, dataQualityReport } from '../backtest.js';

function candlesFromCloses(closes, start = 1700000000, step = 86400) {
  return closes.map((c, i) => ({ t: start + i * step, o: i === 0 ? c : closes[i - 1], h: c * 1.01, l: c * 0.99, c, v: 1000 }));
}

test('sma computes trailing averages with null warmup', () => {
  const out = sma([1, 2, 3, 4, 5], 3);
  assert.deepEqual(out, [null, null, 2, 3, 4]);
});

test('maxDrawdown finds peak-to-trough decline', () => {
  const dd = maxDrawdown([100, 120, 90, 110, 60]);
  assert.equal(Math.round(dd.maxDrawdown * 100), 50);
  assert.equal(dd.peakIdx, 1);
  assert.equal(dd.troughIdx, 4);
});

test('no-lookahead: signal on close fills at next open', () => {
  const closes = Array.from({ length: 30 }, (_, i) => 100 + i); // steady rise
  const candles = candlesFromCloses(closes);
  let calls = [];
  const signal = (i) => { calls.push(i); return i === 5 ? 'enter' : i === 10 ? 'exit' : null; };
  const r = runBacktest(candles, signal, { feeBps: 0, slippageBps: 0 });
  assert.equal(r.trades.length, 1);
  // entry fills at open of candle 6 (= close of candle 5 = 105), exit at open of candle 11 (=110)
  assert.equal(r.trades[0].entryPrice, 105);
  assert.equal(r.trades[0].exitPrice, 110);
  assert.ok(Math.abs(r.trades[0].returnPct - (110 / 105 - 1) * 100) < 1e-9);
});

test('fees and slippage reduce returns and are reported', () => {
  const closes = Array.from({ length: 40 }, (_, i) => 100 + i * 2);
  const candles = candlesFromCloses(closes);
  const signal = (i) => (i === 3 ? 'enter' : i === 20 ? 'exit' : null);
  const free = runBacktest(candles, signal, { feeBps: 0, slippageBps: 0 });
  const costly = runBacktest(candles, signal, { feeBps: 100, slippageBps: 100 });
  assert.ok(costly.finalEquity < free.finalEquity);
  assert.ok(costly.totalFees > 0 && costly.totalSlippageCost > 0);
  assert.equal(costly.assumptions.feeBps, 100);
});

test('open position at end is marked, not counted as closed trade', () => {
  const closes = Array.from({ length: 30 }, (_, i) => 100 + i);
  const r = runBacktest(candlesFromCloses(closes), (i) => (i === 3 ? 'enter' : null), { feeBps: 0, slippageBps: 0 });
  assert.equal(r.trades.length, 0);
  assert.ok(r.openPosition && r.openPosition.unrealizedPnl > 0);
  assert.equal(r.winRatePct, null);
});

test('sma crossover enters on up-cross and exits on down-cross', () => {
  const closes = [...Array(25).fill(100), 110, 120, 130, 140, 150, 140, 130, 120, 110, 100, 95, 90, 85, 80, 75, 70, 65, 60, 55, 50];
  const r = runBacktest(candlesFromCloses(closes), smaCrossoverSignal(3, 8), { feeBps: 0, slippageBps: 0 });
  assert.ok(r.trades.length >= 1);
  assert.ok(r.trades[0].entryPrice > 100);
});

test('dip buyer enters after drawdown and exits at take-profit', () => {
  const closes = [...Array(35).fill(100), 90, 85, 79, 80, 85, 92, 100, 105, 110, 115];
  const r = runBacktest(candlesFromCloses(closes), dipBuyerSignal({ lookback: 30, dipPct: 20, takeProfitPct: 25, stopLossPct: 15 }), { feeBps: 0, slippageBps: 0 });
  assert.ok(r.trades.length >= 1);
  assert.ok(r.trades[0].pnl > 0);
});

test('buyAndHold tracks price with entry costs', () => {
  const closes = Array.from({ length: 20 }, (_, i) => 100 * Math.pow(1.05, i));
  const bh = buyAndHold(candlesFromCloses(closes), { feeBps: 0, slippageBps: 0 });
  assert.ok(Math.abs(bh.totalReturnPct - (Math.pow(1.05, 19) - 1) * 100) < 0.5);
});

test('validation rejects bad data', () => {
  assert.throws(() => runBacktest([{ t: 1, o: 1, h: 1, l: 1, c: 1 }], () => null), /at least 10/);
  const bad = candlesFromCloses(Array(15).fill(100)); bad[3].c = -1;
  assert.throws(() => runBacktest(bad, () => null), /Non-positive/);
});

test('dataQualityReport flags gaps and zero volume', () => {
  const candles = candlesFromCloses(Array(20).fill(100));
  candles[10].t += 86400 * 5; // create a gap (shift this and later)
  for (let i = 11; i < candles.length; i++) candles[i].t += 86400 * 5;
  candles[5].v = 0;
  const q = dataQualityReport(candles, { pool_created_at: '2024-01-01T00:00:00Z', reserve_in_usd: '5000' });
  assert.ok(q.gaps.length >= 1);
  assert.equal(q.zeroVolumeCandles, 1);
  assert.equal(q.reserveUsd, 5000);
});
