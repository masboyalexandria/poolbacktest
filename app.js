import { runBacktest, smaCrossoverSignal, dipBuyerSignal, buyAndHold, dataQualityReport } from './backtest.js';

const CG = 'https://api.coingecko.com/api/v3/onchain';
const GT = 'https://api.geckoterminal.com/api/v2'; // CoinGecko's onchain data product; keyless public tier
const $ = (id) => document.getElementById(id);
let selectedPool = null;
let lastRun = null;

const fmtUsd = (n) => n == null || !isFinite(n) ? '—' : '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
const fmtPct = (n) => n == null || !isFinite(n) ? '—' : (n >= 0 ? '+' : '') + n.toFixed(2) + '%';
const fmtPrice = (n) => { if (n == null || !isFinite(n)) return '—'; return n >= 1 ? n.toFixed(4) : n.toPrecision(4); };

async function api(path) {
  // Prefer the CoinGecko onchain API (uses a saved demo/Analyst key when present);
  // fall back to the keyless GeckoTerminal public tier, which serves the same
  // CoinGecko onchain dataset, so the tool works for every visitor.
  const key = localStorage.getItem('cg_api_key');
  const headers = { accept: 'application/json' };
  if (key) headers['x-cg-demo-api-key'] = key;
  const cgRes = await fetch(CG + path, { headers });
  if (cgRes.ok) return cgRes.json();
  const gtRes = await fetch(GT + path, { headers: { accept: 'application/json' } });
  if (!gtRes.ok) throw new Error(`Data API ${gtRes.status} on ${path}`);
  return gtRes.json();
}

function poolCard(p) {
  const a = p.attributes;
  const ageDays = Math.max(0, Math.floor((Date.now() - new Date(a.pool_created_at)) / 86400000));
  const el = document.createElement('div');
  el.className = 'pool';
  el.innerHTML = `<b>${a.name}</b> <span class="small">${p.relationships?.dex?.data?.id || ''}</span><br>
    <span class="small">Liquidity ${fmtUsd(Number(a.reserve_in_usd))} · 24h vol ${fmtUsd(Number(a.volume_usd?.h24))} · age ${ageDays}d<br>
    24h ${fmtPct(Number(a.price_change_percentage?.h24))} · ${a.address.slice(0, 6)}…${a.address.slice(-4)}</span>`;
  el.onclick = () => selectPool(p);
  return el;
}

async function loadTrending() {
  $('pools').innerHTML = '<span class="small">Loading trending Solana pools from CoinGecko…</span>';
  const json = await api('/networks/solana/trending_pools?page=1');
  $('pools').innerHTML = '';
  json.data.slice(0, 6).forEach(p => $('pools').appendChild(poolCard(p)));
}

async function searchPools() {
  const q = $('q').value.trim();
  if (!q) return loadTrending();
  $('pools').innerHTML = '<span class="small">Searching…</span>';
  const json = await api(`/search/pools?query=${encodeURIComponent(q)}`);
  const sol = json.data.filter(p => p.id.startsWith('solana_'));
  $('pools').innerHTML = sol.length ? '' : '<span class="small">No Solana pools found for that query.</span>';
  sol.slice(0, 6).forEach(p => $('pools').appendChild(poolCard(p)));
}

function selectPool(p) {
  selectedPool = p;
  const a = p.attributes;
  const ageDays = Math.max(0, Math.floor((Date.now() - new Date(a.pool_created_at)) / 86400000));
  const liq = Number(a.reserve_in_usd);
  const thin = liq < 50000;
  $('poolInfo').innerHTML = `<div class="risk"><b>Selected: ${a.name}</b> (${p.relationships?.dex?.data?.id || ''})<br>
    Liquidity (reserve) ${fmtUsd(liq)} · FDV ${fmtUsd(Number(a.fdv_usd))} · 24h volume ${fmtUsd(Number(a.volume_usd?.h24))} · pool age ${ageDays} days · created ${a.pool_created_at}<br>
    ${thin ? '⚠ Thin pool: under $50k liquidity. Real fills would slip hard — raise the slippage assumption before trusting any result.' : 'Liquidity is comparatively deep for a long-tail pool; still check drawdown before trusting returns.'}<br>
    <span class="small">Pool address ${a.address} · Data: CoinGecko onchain API</span></div>`;
  runBacktestUI();
}

async function fetchCandles(address, tf) {
  const limit = tf === 'day' ? 1000 : 1000;
  const json = await api(`/networks/solana/pools/${address}/ohlcv/${tf}?aggregate=1&limit=${limit}`);
  const list = json.data.attributes.ohlcv_list.slice().reverse();
  return list.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }));
}

function drawChart(strategyEq, bhEq) {
  const cv = $('chart'), ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height, pad = 30;
  ctx.clearRect(0, 0, W, H);
  const all = [...strategyEq, ...bhEq];
  const min = Math.min(...all), max = Math.max(...all), span = max - min || 1;
  const x = (i) => pad + (W - 2 * pad) * i / (strategyEq.length - 1);
  const y = (v) => H - pad - (H - 2 * pad) * (v - min) / span;
  const line = (eq, color) => { ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.beginPath(); eq.forEach((v, i) => i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v))); ctx.stroke(); };
  line(bhEq, '#7d8aa0'); line(strategyEq, '#37d99a');
  ctx.fillStyle = '#93a4bd'; ctx.font = '12px system-ui';
  ctx.fillText(fmtUsd(max), 4, 14); ctx.fillText(fmtUsd(min), 4, H - 6);
}

async function runBacktestUI() {
  if (!selectedPool) { $('poolInfo').innerHTML = '<span class="small">Pick a pool first.</span>'; return; }
  const a = selectedPool.attributes;
  const tf = $('tf').value;
  const opts = {
    initialCapital: Number($('capital').value) || 1000,
    feeBps: Number($('feeBps').value) || 0,
    slippageBps: Number($('slipBps').value) || 0,
  };
  let signal, strategyName;
  if ($('strategy').value === 'sma') {
    const fast = Number($('fast').value), slow = Number($('slow').value);
    signal = smaCrossoverSignal(fast, slow); strategyName = `SMA crossover ${fast}/${slow}`;
  } else {
    const p = { lookback: Number($('lookback').value), dipPct: Number($('dipPct').value), takeProfitPct: Number($('tpPct').value), stopLossPct: Number($('slPct').value) };
    signal = dipBuyerSignal(p); strategyName = `Dip buyer (lookback ${p.lookback}, dip ${p.dipPct}%, TP ${p.takeProfitPct}%, SL ${p.stopLossPct}%)`;
  }
  $('results').style.display = 'block';
  $('stats').innerHTML = '<span class="small">Fetching pool history from CoinGecko and running…</span>';
  try {
    const candles = await fetchCandles(a.address, tf);
    const r = runBacktest(candles, signal, opts);
    const bh = buyAndHold(candles, opts);
    const q = dataQualityReport(candles, a);
    lastRun = { pool: { name: a.name, address: a.address, dex: selectedPool.relationships?.dex?.data?.id }, strategy: strategyName, timeframe: tf, assumptions: r.assumptions, result: { totalReturnPct: r.totalReturnPct, maxDrawdownPct: r.maxDrawdownPct, winRatePct: r.winRatePct, trades: r.trades, totalFees: r.totalFees, totalSlippageCost: r.totalSlippageCost, exposurePct: r.exposurePct, openPosition: r.openPosition }, buyAndHold: { totalReturnPct: bh.totalReturnPct, maxDrawdownPct: bh.maxDrawdownPct }, dataQuality: q, generatedAt: new Date().toISOString(), dataSource: 'CoinGecko onchain API' };
    const cls = (n) => n >= 0 ? 'pos' : 'neg';
    $('stats').innerHTML = [
      ['Strategy return', `<span class="${cls(r.totalReturnPct)}">${fmtPct(r.totalReturnPct)}</span>`],
      ['Buy & hold', `<span class="${cls(bh.totalReturnPct)}">${fmtPct(bh.totalReturnPct)}</span>`],
      ['Max drawdown', `<span class="neg">-${r.maxDrawdownPct.toFixed(2)}%</span>`],
      ['Win rate (closed)', r.winRatePct == null ? 'no closed trades' : r.winRatePct.toFixed(1) + '%'],
      ['Trades', r.trades.length],
      ['Fees paid', fmtUsd(r.totalFees)],
      ['Slippage cost', fmtUsd(r.totalSlippageCost)],
      ['Time in market', r.exposurePct.toFixed(1) + '%'],
    ].map(([k, v]) => `<div class="stat"><div class="small">${k}</div><div class="v">${v}</div></div>`).join('');
    drawChart(r.equity, bh.equity);
    $('riskBox').innerHTML = `<b>Risk &amp; data quality — read before the return.</b><br>
      Pool liquidity ${fmtUsd(q.reserveUsd)} · history ${q.candleCount} ${tf} candles (${q.from.slice(0, 10)} → ${q.to.slice(0, 10)}) · price is ${q.drawdownFromPeriodHighPct.toFixed(1)}% below its period high.<br>
      Gaps in history: ${q.gaps.length} · zero-volume candles: ${q.zeroVolumeCandles}. ${q.survivorshipNote}<br>
      Assumptions: ${opts.feeBps} bps fee + ${opts.slippageBps} bps slippage per fill, signal on close → fill at next open, long-only, ${strategyName}.`;
    $('trades').innerHTML = '<tr><th>Entry</th><th>Exit</th><th>Entry $</th><th>Exit $</th><th>P&amp;L</th><th>Return</th><th>Fees</th><th>Bars</th></tr>' +
      (r.trades.length ? r.trades.map(t => `<tr><td>${new Date(t.entryTime * 1000).toISOString().slice(0, 10)}</td><td>${new Date(t.exitTime * 1000).toISOString().slice(0, 10)}</td><td>${fmtPrice(t.entryPrice)}</td><td>${fmtPrice(t.exitPrice)}</td><td class="${cls(t.pnl)}">${fmtUsd(t.pnl)}</td><td class="${cls(t.returnPct)}">${fmtPct(t.returnPct)}</td><td>${fmtUsd(t.fees)}</td><td>${t.barsHeld}</td></tr>`).join('') : '<tr><td colspan="8">No closed trades in this window. Try a longer timeframe or looser parameters.</td></tr>');
  } catch (e) {
    $('stats').innerHTML = `<span class="small">Could not run: ${e.message}. CoinGecko public rate limits can bite — wait a few seconds and retry.</span>`;
  }
}

$('searchBtn').onclick = searchPools;
$('trendBtn').onclick = loadTrending;
$('runBtn').onclick = runBacktestUI;
$('strategy').onchange = () => {
  const smaMode = $('strategy').value === 'sma';
  $('smaParams').style.display = smaMode ? 'flex' : 'none';
  $('dipParams').style.display = smaMode ? 'none' : 'flex';
};
$('exportBtn').onclick = () => {
  if (!lastRun) return;
  const blob = new Blob([JSON.stringify(lastRun, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = 'poolbacktest-decision-log.json'; a.click();
};

// First screen = proof: load trending pools and auto-run on an established pool.
(async () => {
  try {
    await loadTrending();
    const json = await api('/search/pools?query=AVA');
    const ava = json.data.find(p => p.id.startsWith('solana_') && p.relationships?.dex?.data?.id === 'raydium') || json.data.find(p => p.id.startsWith('solana_'));
    if (ava) selectPool(ava);
  } catch (e) { $('pools').innerHTML = `<span class="small">${e.message}</span>`; }
})();
