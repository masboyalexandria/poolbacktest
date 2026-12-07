import { runBacktest, smaCrossoverSignal, dipBuyerSignal, buyAndHold, dataQualityReport } from './backtest.js';
import { writeFileSync, mkdirSync } from 'node:fs';

const POOL = 'GjvW8JQSpKG5ogjyD3zozfaeJSShTajS5ZFrexT8L12k'; // AVA / SOL, Raydium
const base = 'https://api.geckoterminal.com/api/v2'; // CoinGecko onchain dataset, keyless public tier
const poolRes = await fetch(`${base}/networks/solana/pools/${POOL}`);
const poolJson = await poolRes.json();
const pool = poolJson.data;
const ohlcvRes = await fetch(`${base}/networks/solana/pools/${POOL}/ohlcv/day?aggregate=1&limit=1000`);
const ohlcvJson = await ohlcvRes.json();
const candles = ohlcvJson.data.attributes.ohlcv_list.slice().reverse().map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }));
const opts = { initialCapital: 1000, feeBps: 25, slippageBps: 50 };
const sma = runBacktest(candles, smaCrossoverSignal(9, 21), opts);
const dip = runBacktest(candles, dipBuyerSignal({ lookback: 30, dipPct: 20, takeProfitPct: 25, stopLossPct: 15 }), opts);
const bh = buyAndHold(candles, opts);
const q = dataQualityReport(candles, pool.attributes);
const out = {
  pool: { name: pool.attributes.name, address: POOL, reserveUsd: pool.attributes.reserve_in_usd, created: pool.attributes.pool_created_at },
  candles: candles.length, from: q.from, to: q.to,
  sma921: { ret: +sma.totalReturnPct.toFixed(2), dd: +sma.maxDrawdownPct.toFixed(2), trades: sma.trades.length, winRate: sma.winRatePct, fees: +sma.totalFees.toFixed(2), slip: +sma.totalSlippageCost.toFixed(2) },
  dip: { ret: +dip.totalReturnPct.toFixed(2), dd: +dip.maxDrawdownPct.toFixed(2), trades: dip.trades.length, winRate: dip.winRatePct },
  buyHold: { ret: +bh.totalReturnPct.toFixed(2), dd: +bh.maxDrawdownPct.toFixed(2) },
  quality: { gaps: q.gaps.length, zeroVol: q.zeroVolumeCandles, ddFromHigh: +q.drawdownFromPeriodHighPct.toFixed(1) },
  equitySma: sma.equity, equityBh: bh.equity, times: candles.map(k => k.t),
};
mkdirSync('docs', { recursive: true });
writeFileSync('docs/live-proof.json', JSON.stringify(out, null, 2));
console.log(JSON.stringify({ pool: out.pool, candles: out.candles, from: out.from, to: out.to, sma921: out.sma921, dip: out.dip, buyHold: out.buyHold, quality: out.quality }, null, 2));
