import type {
  Candle,
  EnrichedCandle,
  IndicatorConfig,
  ScoreCriterion,
  ScoreResult,
} from '../types/trading.ts';

export const DEFAULT_INDICATOR_CONFIG: IndicatorConfig = {
  emaFast: 9,
  emaSlow: 21,
  rsiPeriod: 14,
  rsiOs: 30,
  rsiOb: 70,
  macdFast: 12,
  macdSlow: 26,
  macdSig: 9,
};

function calcEmaSeries(values: number[], span: number): number[] {
  if (values.length === 0) return [];
  const alpha = 2 / (Math.max(1, span) + 1);
  const out: number[] = new Array(values.length);
  out[0] = values[0];
  for (let i = 1; i < values.length; i++) {
    out[i] = values[i] * alpha + out[i - 1] * (1 - alpha);
  }
  return out;
}

export function calcIndicators(
  candles: Candle[],
  cfg: IndicatorConfig = DEFAULT_INDICATOR_CONFIG
): EnrichedCandle[] {
  if (candles.length === 0) return [];

  const closes = candles.map((c) => c.close);
  const emaF = calcEmaSeries(closes, cfg.emaFast);
  const emaS = calcEmaSeries(closes, cfg.emaSlow);

  const e1 = calcEmaSeries(closes, cfg.macdFast);
  const e2 = calcEmaSeries(closes, cfg.macdSlow);
  const macdLine = e1.map((v, i) => v - e2[i]);
  const macdSigLine = calcEmaSeries(macdLine, cfg.macdSig);

  // RSI(14) using Wilder's smoothing (matches Binance / TradingView charts)
  const rsiLine: Array<number | null> = new Array(candles.length).fill(null);
  const gains: number[] = new Array(candles.length).fill(0);
  const losses: number[] = new Array(candles.length).fill(0);
  for (let i = 1; i < candles.length; i++) {
    const diff = closes[i] - closes[i - 1];
    gains[i] = diff > 0 ? diff : 0;
    losses[i] = diff < 0 ? -diff : 0;
  }

  const period = Math.max(2, cfg.rsiPeriod);
  if (candles.length > period) {
    let avgGain = 0;
    let avgLoss = 0;
    for (let j = 1; j <= period; j++) {
      avgGain += gains[j];
      avgLoss += losses[j];
    }
    avgGain /= period;
    avgLoss /= period;

    rsiLine[period] =
      avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss);

    for (let i = period + 1; i < candles.length; i++) {
      avgGain = (avgGain * (period - 1) + gains[i]) / period;
      avgLoss = (avgLoss * (period - 1) + losses[i]) / period;
      if (avgLoss === 0) {
        rsiLine[i] = avgGain === 0 ? 50 : 100;
      } else {
        const rs = avgGain / avgLoss;
        rsiLine[i] = 100 - 100 / (1 + rs);
      }
    }
  }

  // Bollinger Bands (window 20, sample std ddof=1 * 2)
  const bbWindow = 20;
  const bbMid: Array<number | null> = new Array(candles.length).fill(null);
  const bbUp: Array<number | null> = new Array(candles.length).fill(null);
  const bbDn: Array<number | null> = new Array(candles.length).fill(null);

  for (let i = bbWindow - 1; i < candles.length; i++) {
    let sum = 0;
    for (let j = i - bbWindow + 1; j <= i; j++) {
      sum += closes[j];
    }
    const mean = sum / bbWindow;
    let sqDiff = 0;
    for (let j = i - bbWindow + 1; j <= i; j++) {
      const d = closes[j] - mean;
      sqDiff += d * d;
    }
    const std = Math.sqrt(sqDiff / (bbWindow - 1));
    bbMid[i] = mean;
    bbUp[i] = mean + std * 2;
    bbDn[i] = mean - std * 2;
  }

  const enoughData = candles.length >= 30;

  return candles.map((c, i) => ({
    ...c,
    emaFast: enoughData ? emaF[i] : null,
    emaSlow: enoughData ? emaS[i] : null,
    rsi: enoughData ? rsiLine[i] : null,
    macd: enoughData ? macdLine[i] : null,
    macdSig: enoughData ? macdSigLine[i] : null,
    macdHist: enoughData ? macdLine[i] - macdSigLine[i] : null,
    bbMid: enoughData ? bbMid[i] : null,
    bbUp: enoughData ? bbUp[i] : null,
    bbDn: enoughData ? bbDn[i] : null,
  }));
}

export function calcScore(
  enriched: EnrichedCandle[],
  cfg: IndicatorConfig = DEFAULT_INDICATOR_CONFIG
): ScoreResult {
  if (enriched.length < 2) {
    return { buy: 0, sell: 0, buyReasons: [], sellReasons: [], criteria: [] };
  }

  const cur = enriched[enriched.length - 1];
  const prev = enriched[enriched.length - 2];

  if (
    cur.emaFast === null ||
    cur.emaSlow === null ||
    prev.emaFast === null ||
    prev.emaSlow === null ||
    cur.macd === null ||
    cur.macdSig === null ||
    prev.macd === null ||
    prev.macdSig === null
  ) {
    return { buy: 0, sell: 0, buyReasons: [], sellReasons: [], criteria: [] };
  }

  let bs = 0;
  let ss = 0;
  const br: string[] = [];
  const sr: string[] = [];
  const criteria: ScoreCriterion[] = [];

  const fmtInd = (v: number) =>
    v >= 1000 ? v.toFixed(2) : v >= 10 ? v.toFixed(3) : v.toFixed(4);

  // 1. EMA 9/21 cross, trend & early reclaim (up to 3 points)
  let emaBuy = 0;
  let emaSell = 0;
  let emaNote = `EMA${cfg.emaFast} (${fmtInd(cur.emaFast)}) ≈ EMA${cfg.emaSlow} (${fmtInd(cur.emaSlow)})`;
  if (prev.emaFast <= prev.emaSlow && cur.emaFast > cur.emaSlow) {
    emaBuy = 3;
    bs += 3;
    br.push('Кросс EMA↑');
    emaNote = `EMA${cfg.emaFast} (${fmtInd(cur.emaFast)}) пересекла EMA${cfg.emaSlow} (${fmtInd(cur.emaSlow)}) вверх`;
  } else if (prev.emaFast >= prev.emaSlow && cur.emaFast < cur.emaSlow) {
    emaSell = 3;
    ss += 3;
    sr.push('Кросс EMA↓');
    emaNote = `EMA${cfg.emaFast} (${fmtInd(cur.emaFast)}) пересекла EMA${cfg.emaSlow} (${fmtInd(cur.emaSlow)}) вниз`;
  } else if (cur.close > cur.emaFast && cur.emaFast > cur.emaSlow && cur.emaFast >= prev.emaFast) {
    emaBuy = 2;
    bs += 2;
    br.push('EMA9 > EMA21');
    emaNote = `Цена и EMA${cfg.emaFast} (${fmtInd(cur.emaFast)}) растут выше EMA${cfg.emaSlow} (${fmtInd(cur.emaSlow)})`;
  } else if (cur.close < cur.emaFast && cur.emaFast < cur.emaSlow && cur.emaFast <= prev.emaFast) {
    emaSell = 2;
    ss += 2;
    sr.push('EMA9 < EMA21');
    emaNote = `Цена и EMA${cfg.emaFast} (${fmtInd(cur.emaFast)}) снижаются ниже EMA${cfg.emaSlow} (${fmtInd(cur.emaSlow)})`;
  } else if (cur.emaFast < cur.emaSlow && cur.close > cur.emaFast) {
    emaBuy = 1;
    bs += 1;
    br.push('Возврат выше EMA9');
    emaNote = `Цена (${fmtInd(cur.close)}) вышла выше EMA${cfg.emaFast} (${fmtInd(cur.emaFast)}) — попытка разворота вверх`;
  } else if (cur.emaFast > cur.emaSlow && cur.close < cur.emaFast) {
    emaSell = 1;
    ss += 1;
    sr.push('Откат ниже EMA9');
    emaNote = `Цена (${fmtInd(cur.close)}) ушла ниже EMA${cfg.emaFast} (${fmtInd(cur.emaFast)}) — признак отката вниз`;
  } else if (cur.emaFast > cur.emaSlow) {
    emaBuy = 1;
    bs += 1;
    br.push('EMA9 > EMA21');
    emaNote = `EMA${cfg.emaFast} (${fmtInd(cur.emaFast)}) выше EMA${cfg.emaSlow} (${fmtInd(cur.emaSlow)})`;
  } else if (cur.emaFast < cur.emaSlow) {
    emaSell = 1;
    ss += 1;
    sr.push('EMA9 < EMA21');
    emaNote = `EMA${cfg.emaFast} (${fmtInd(cur.emaFast)}) ниже EMA${cfg.emaSlow} (${fmtInd(cur.emaSlow)})`;
  }
  criteria.push({
    id: 'ema_cross',
    label: `EMA ${cfg.emaFast}/${cfg.emaSlow}`,
    maxPoints: 3,
    buyPoints: emaBuy,
    sellPoints: emaSell,
    note: emaNote,
  });

  // 2. Candle & live momentum impulse (1 point)
  let trendBuy = 0;
  let trendSell = 0;
  let trendNote = 'Свеча без выраженного одностороннего импульса';
  if (cur.close > cur.open && cur.close > prev.close) {
    trendBuy = 1;
    bs += 1;
    br.push('Импульс↑');
    trendNote = 'Текущая свеча зелёная и выше предыдущего закрытия';
  } else if (cur.close < cur.open && cur.close < prev.close) {
    trendSell = 1;
    ss += 1;
    sr.push('Импульс↓');
    trendNote = 'Текущая свеча красная и ниже предыдущего закрытия';
  }
  criteria.push({
    id: 'trend',
    label: 'Импульс свечи',
    maxPoints: 1,
    buyPoints: trendBuy,
    sellPoints: trendSell,
    note: trendNote,
  });

  // 3. RSI (14) (up to 2 points)
  let rsiBuy = 0;
  let rsiSell = 0;
  let rsiNote =
    cur.rsi !== null
      ? `RSI(14) = ${cur.rsi.toFixed(1)} (нейтральная зона 45–55)`
      : 'Нет данных';
  if (cur.rsi !== null) {
    if (cur.rsi < cfg.rsiOs) {
      rsiBuy = 2;
      bs += 2;
      br.push(`RSI=${cur.rsi.toFixed(1)}`);
      rsiNote = `RSI(14) = ${cur.rsi.toFixed(1)} — перепроданность (< ${cfg.rsiOs}), вероятен отскок вверх`;
    } else if (cur.rsi > cfg.rsiOb) {
      rsiSell = 2;
      ss += 2;
      sr.push(`RSI=${cur.rsi.toFixed(1)}`);
      rsiNote = `RSI(14) = ${cur.rsi.toFixed(1)} — перекупленность (> ${cfg.rsiOb}), вероятен откат вниз`;
    } else if (cur.rsi >= 55) {
      rsiBuy = 1;
      bs += 1;
      br.push(`RSI=${cur.rsi.toFixed(1)}`);
      rsiNote = `RSI(14) = ${cur.rsi.toFixed(1)} — зона покупателей (>= 55)`;
    } else if (cur.rsi <= 45) {
      rsiSell = 1;
      ss += 1;
      sr.push(`RSI=${cur.rsi.toFixed(1)}`);
      rsiNote = `RSI(14) = ${cur.rsi.toFixed(1)} — зона продавцов (<= 45)`;
    }
  }
  criteria.push({
    id: 'rsi',
    label: `RSI (${cfg.rsiPeriod})`,
    maxPoints: 2,
    buyPoints: rsiBuy,
    sellPoints: rsiSell,
    note: rsiNote,
  });

  // 4. MACD cross & histogram direction (up to 2 points)
  let macdBuy = 0;
  let macdSell = 0;
  let macdNote = 'MACD разворачивается или нейтрален';
  const curHist = cur.macdHist ?? cur.macd - cur.macdSig;
  const prevHist = prev.macdHist ?? prev.macd - prev.macdSig;

  if (prev.macd <= prev.macdSig && cur.macd > cur.macdSig) {
    macdBuy = 2;
    bs += 2;
    br.push('MACD↑');
    macdNote = 'Бычье пересечение MACD выше сигнальной';
  } else if (prev.macd >= prev.macdSig && cur.macd < cur.macdSig) {
    macdSell = 2;
    ss += 2;
    sr.push('MACD↓');
    macdNote = 'Медвежье пересечение MACD ниже сигнальной';
  } else if (cur.macd > cur.macdSig && curHist >= prevHist) {
    macdBuy = 1;
    bs += 1;
    br.push('MACD > Sig');
    macdNote = 'MACD выше сигнальной и импульс роста сохраняется';
  } else if (cur.macd < cur.macdSig && curHist <= prevHist) {
    macdSell = 1;
    ss += 1;
    sr.push('MACD < Sig');
    macdNote = 'MACD ниже сигнальной и давление вниз сохраняется';
  } else if (cur.macd < cur.macdSig && curHist > prevHist) {
    macdBuy = 1;
    bs += 1;
    br.push('MACD ослабляет↓');
    macdNote = 'Медвежий импульс MACD затухает (гистограмма растёт вверх)';
  } else if (cur.macd > cur.macdSig && curHist < prevHist) {
    macdSell = 1;
    ss += 1;
    sr.push('MACD ослабляет↑');
    macdNote = 'Бычий импульс MACD затухает (гистограмма снижается)';
  }
  criteria.push({
    id: 'macd',
    label: `MACD (${cfg.macdFast}/${cfg.macdSlow}/${cfg.macdSig})`,
    maxPoints: 2,
    buyPoints: macdBuy,
    sellPoints: macdSell,
    note: macdNote,
  });

  // 5. Bollinger Bands (1 point)
  let bbBuy = 0;
  let bbSell = 0;
  let bbNote = 'Цена в равновесии внутри канала BB';
  if (cur.bbDn !== null && cur.bbUp !== null && cur.bbMid !== null) {
    if (cur.close <= cur.bbDn) {
      bbBuy = 1;
      bs += 1;
      br.push('BB↓');
      bbNote = 'Выход к нижней границе BB — возможен возврат вверх';
    } else if (cur.close >= cur.bbUp) {
      bbSell = 1;
      ss += 1;
      sr.push('BB↑');
      bbNote = 'Выход к верхней границе BB — возможен откат вниз';
    } else if (cur.close > cur.bbMid && cur.close > prev.close && (cur.rsi === null || cur.rsi <= cfg.rsiOb)) {
      bbBuy = 1;
      bs += 1;
      br.push('BB верх');
      bbNote = 'Цена выше средней линии Bollinger и растёт';
    } else if (cur.close < cur.bbMid && cur.close < prev.close && (cur.rsi === null || cur.rsi >= cfg.rsiOs)) {
      bbSell = 1;
      ss += 1;
      sr.push('BB низ');
      bbNote = 'Цена ниже средней линии Bollinger и снижается';
    }
  }
  criteria.push({
    id: 'bollinger',
    label: 'Bollinger Bands (20, 2)',
    maxPoints: 1,
    buyPoints: bbBuy,
    sellPoints: bbSell,
    note: bbNote,
  });

  return {
    buy: bs,
    sell: ss,
    buyReasons: br,
    sellReasons: sr,
    criteria,
  };
}

export function calcPositionSize(
  balance: number,
  price: number,
  riskPerTrade: number,
  stopLossPct: number
): number {
  if (price <= 0 || stopLossPct <= 0 || balance <= 0) return 0;
  const riskAmt = balance * riskPerTrade;
  return riskAmt / (price * stopLossPct);
}
