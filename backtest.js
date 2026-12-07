// PoolBacktest engine — pure, dependency-free. Works in browser and Node.
// Candles: [{t, o, h, l, c, v}] ascending by time. Prices in USD (quote = USD value of base token).
// Every result carries its assumptions: fees and slippage are applied per fill and reported,
// never hidden. No lookahead: signals use only candles up to the previous close; fills happen
// at the next candle's open.

export function sma(values, period) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function maxDrawdown(equity) {
  let peak = -Infinity, maxDd = 0, peakIdx = 0, troughIdx = 0, curPeakIdx = 0;
  for (let i = 0; i < equity.length; i++) {
    if (equity[i] > peak) { peak = equity[i]; curPeakIdx = i; }
    const dd = peak > 0 ? (peak - equity[i]) / peak : 0;
    if (dd > maxDd) { maxDd = dd; peakIdx = curPeakIdx; troughIdx = i; }
  }
  return { maxDrawdown: maxDd, peakIdx, troughIdx };
}

function validateCandles(candles) {
  if (!Array.isArray(candles) || candles.length < 10) throw new Error('Need at least 10 candles');
  for (let i = 0; i < candles.length; i++) {
    const k = candles[i];
    if (![k.t, k.o, k.h, k.l, k.c].every(Number.isFinite)) throw new Error(`Bad candle at ${i}`);
    if (k.o <= 0 || k.c <= 0) throw new Error(`Non-positive price at ${i}`);
    if (i > 0 && k.t <= candles[i - 1].t) throw new Error('Candles must be strictly ascending');
  }
}

// Generic long-only backtest driven by a signal function.
// signal(i, candles, state) -> 'enter' | 'exit' | null, evaluated on close of candle i,
// executed at open of candle i+1.
export function runBacktest(candles, signal, opts = {}) {
  validateCandles(candles);
  const {
    initialCapital = 1000,
    feeBps = 25,          // pool swap fee, basis points per fill
    slippageBps = 50,     // adverse slippage per fill
    positionFraction = 1, // fraction of equity deployed per entry
  } = opts;
  if (feeBps < 0 || slippageBps < 0) throw new Error('Costs cannot be negative');
  if (positionFraction <= 0 || positionFraction > 1) throw new Error('positionFraction must be in (0,1]');

  const feeRate = feeBps / 10000, slipRate = slippageBps / 10000;
  let cash = initialCapital, units = 0, entry = null;
  const trades = [], equity = [], exposure = [];
  let totalFees = 0, totalSlippageCost = 0;

  for (let i = 0; i < candles.length; i++) {
    const k = candles[i];
    // execute pending signal from previous close at this open
    if (i > 0) {
      const sig = signal(i - 1, candles, { inPosition: units > 0, entry });
      if (sig === 'enter' && units === 0) {
        const spend = cash * positionFraction;
        const fillPrice = k.o * (1 + slipRate);
        const fee = spend * feeRate;
        units = (spend - fee) / fillPrice;
        totalFees += fee;
        totalSlippageCost += spend * slipRate / (1 + slipRate);
        cash -= spend;
        entry = { t: k.t, price: fillPrice, spend, fee, index: i };
      } else if (sig === 'exit' && units > 0) {
        const fillPrice = k.o * (1 - slipRate);
        const gross = units * fillPrice;
        const fee = gross * feeRate;
        const proceeds = gross - fee;
        totalFees += fee;
        totalSlippageCost += units * k.o * slipRate;
        cash += proceeds;
        trades.push({
          entryTime: entry.t, exitTime: k.t,
          entryPrice: entry.price, exitPrice: fillPrice,
          spend: entry.spend, proceeds,
          pnl: proceeds - entry.spend,
          returnPct: (proceeds / entry.spend - 1) * 100,
          fees: entry.fee + fee, barsHeld: i - entry.index,
        });
        units = 0; entry = null;
      }
    }
    equity.push(cash + units * k.c);
    exposure.push(units > 0 ? 1 : 0);
  }
  // close any open position at last close (marked, with exit costs) for honest reporting
  let openPosition = null;
  if (units > 0) {
    const last = candles[candles.length - 1];
    const fillPrice = last.c * (1 - slipRate);
    const gross = units * fillPrice, fee = gross * feeRate;
    openPosition = {
      entryTime: entry.t, entryPrice: entry.price,
      markPrice: last.c, unrealizedPnl: (gross - fee) - entry.spend,
      note: 'Still open at end of data; marked at last close minus exit costs. Not counted in closed-trade stats.',
    };
  }
  const finalEquity = equity[equity.length - 1];
  const wins = trades.filter(t => t.pnl > 0);
  const dd = maxDrawdown(equity);
  return {
    initialCapital, finalEquity,
    totalReturnPct: (finalEquity / initialCapital - 1) * 100,
    maxDrawdownPct: dd.maxDrawdown * 100,
    trades, openPosition, equity, exposure,
    totalFees, totalSlippageCost,
    winRatePct: trades.length ? (wins.length / trades.length) * 100 : null,
    exposurePct: (exposure.reduce((a, b) => a + b, 0) / exposure.length) * 100,
    assumptions: { feeBps, slippageBps, positionFraction, fillModel: 'signal on close, fill at next open', longOnly: true },
  };
}

export function smaCrossoverSignal(fast = 9, slow = 21) {
  let fastSma, slowSma;
  return (i, candles) => {
    if (!fastSma) {
      const closes = candles.map(k => k.c);
      fastSma = sma(closes, fast); slowSma = sma(closes, slow);
    }
    if (i < 1 || fastSma[i] == null || slowSma[i] == null || fastSma[i - 1] == null || slowSma[i - 1] == null) return null;
    const crossedUp = fastSma[i - 1] <= slowSma[i - 1] && fastSma[i] > slowSma[i];
    const crossedDown = fastSma[i - 1] >= slowSma[i - 1] && fastSma[i] < slowSma[i];
    if (crossedUp) return 'enter';
    if (crossedDown) return 'exit';
    return null;
  };
}

export function dipBuyerSignal({ lookback = 30, dipPct = 20, takeProfitPct = 25, stopLossPct = 15 } = {}) {
  return (i, candles, state) => {
    if (i < lookback) return null;
    const closes = candles.slice(i - lookback, i + 1).map(k => k.c);
    const rollingHigh = Math.max(...closes);
    const price = candles[i].c;
    if (!state.inPosition) {
      const drawdown = (rollingHigh - price) / rollingHigh * 100;
      return drawdown >= dipPct ? 'enter' : null;
    }
    const entryPrice = state.entry.price;
    const change = (price / entryPrice - 1) * 100;
    if (change >= takeProfitPct) return 'exit';
    if (change <= -stopLossPct) return 'exit';
    return null;
  };
}

export function buyAndHold(candles, opts = {}) {
  const { initialCapital = 1000, feeBps = 25, slippageBps = 50 } = opts;
  const feeRate = feeBps / 10000, slipRate = slippageBps / 10000;
  const first = candles[0], last = candles[candles.length - 1];
  const fillPrice = first.o * (1 + slipRate);
  const units = (initialCapital * (1 - feeRate)) / fillPrice;
  const equity = candles.map(k => units * k.c);
  const dd = maxDrawdown(equity);
  return {
    initialCapital, finalEquity: equity[equity.length - 1],
    totalReturnPct: (equity[equity.length - 1] / initialCapital - 1) * 100,
    maxDrawdownPct: dd.maxDrawdown * 100, equity,
    assumptions: { feeBps, slippageBps, note: 'Single entry at first open, marked at close; exit costs not deducted.' },
  };
}

// Survivorship / data-quality report: gaps, dead-pool signs, coverage.
export function dataQualityReport(candles, pool = {}) {
  const gaps = [];
  for (let i = 1; i < candles.length; i++) {
    const step = candles[i].t - candles[i - 1].t;
    if (i > 1) {
      const prevStep = candles[i - 1].t - candles[i - 2].t;
      if (step > prevStep * 1.5) gaps.push({ after: candles[i - 1].t, gapSeconds: step });
    }
  }
  const zeroVolume = candles.filter(k => !k.v || k.v === 0).length;
  const first = candles[0], last = candles[candles.length - 1];
  const drawdownFromHigh = (Math.max(...candles.map(k => k.h)) - last.c) / Math.max(...candles.map(k => k.h)) * 100;
  return {
    candleCount: candles.length,
    from: new Date(first.t * 1000).toISOString(),
    to: new Date(last.t * 1000).toISOString(),
    gaps, zeroVolumeCandles: zeroVolume,
    drawdownFromPeriodHighPct: drawdownFromHigh,
    poolCreatedAt: pool.pool_created_at || null,
    reserveUsd: pool.reserve_in_usd != null ? Number(pool.reserve_in_usd) : null,
    survivorshipNote: 'CoinGecko onchain history retains pools that later died; this report flags gaps and zero-volume stretches instead of silently dropping them. A backtest on a surviving pool still overstates typical outcomes — read the drawdown and liquidity figures before trusting any return.',
  };
}
