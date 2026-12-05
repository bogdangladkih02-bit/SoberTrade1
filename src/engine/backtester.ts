import { calculateBalanceAllocation, type BalanceCalcInput } from '../types/calculator.ts';
import type { Candle, IndicatorConfig, Timeframe } from '../types/trading.ts';
import { calcIndicators, calcScore } from './indicators.ts';

export type BacktestIndicatorPresetId = 'std' | 'fast' | 'slow';

export interface BacktestParams {
  symbol: string;
  timeframe: Timeframe;
  months: 3 | 6;
  minScore: number;
  indicatorPreset: BacktestIndicatorPresetId;
  calcInput: BalanceCalcInput;
}

export interface BacktestResult {
  symbol: string;
  timeframe: Timeframe;
  months: 3 | 6;
  actualDaysCovered: number;
  candlesCount: number;
  minScore: number;
  indicatorPreset: BacktestIndicatorPresetId;
  indicatorLabel: string;
  totalTrades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  startBalance: number;
  endBalance: number;
  netProfitUsdt: number;
  netProfitPct: number;
  profitFactor: number;
  maxDrawdownPct: number;
  equityCurve: number[];
}

export const BACKTEST_INDICATOR_PRESETS: Record<
  BacktestIndicatorPresetId,
  { label: string; shortLabel: string; config: IndicatorConfig }
> = {
  std: {
    label: 'Стандарт (EMA 9/21 · RSI 30/70)',
    shortLabel: 'EMA 9/21',
    config: {
      emaFast: 9,
      emaSlow: 21,
      rsiPeriod: 14,
      rsiOs: 30,
      rsiOb: 70,
      macdFast: 12,
      macdSlow: 26,
      macdSig: 9,
    },
  },
  fast: {
    label: 'Быстрый (EMA 5/13 · RSI 35/65)',
    shortLabel: 'EMA 5/13',
    config: {
      emaFast: 5,
      emaSlow: 13,
      rsiPeriod: 14,
      rsiOs: 35,
      rsiOb: 65,
      macdFast: 12,
      macdSlow: 26,
      macdSig: 9,
    },
  },
  slow: {
    label: 'Плавный (EMA 12/26 · RSI 25/75)',
    shortLabel: 'EMA 12/26',
    config: {
      emaFast: 12,
      emaSlow: 26,
      rsiPeriod: 14,
      rsiOs: 25,
      rsiOb: 75,
      macdFast: 12,
      macdSlow: 26,
      macdSig: 9,
    },
  },
};

export function runHistoryBacktest(candles: Candle[], params: BacktestParams): BacktestResult {
  const preset = BACKTEST_INDICATOR_PRESETS[params.indicatorPreset] ?? BACKTEST_INDICATOR_PRESETS.std;
  const indCfg = preset.config;
  const enriched = calcIndicators(candles, indCfg);

  const startBalance = Math.max(10, params.calcInput.balance);
  let equity = startBalance;
  let peakEquity = startBalance;
  let maxDdPct = 0;

  let wins = 0;
  let losses = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  const equityCurve: number[] = [startBalance];

  const slPct = Math.max(0.003, params.calcInput.stopLossPct / 100);
  const tpPct = Math.max(0.003, params.calcInput.takeProfitPct / 100);
  const minScore = params.minScore;
  const maxOpp = minScore >= 5 ? 1 : 2;
  const minLead = minScore >= 6 ? 4 : minScore === 5 ? 3 : 2;

  let openTrade: {
    dir: 'BUY' | 'SELL';
    entry: number;
    sl: number;
    tp: number;
    entryUsd: number;
  } | null = null;

  for (let i = 35; i < enriched.length; i++) {
    const bar = enriched[i];

    if (openTrade) {
      let exitReason: 'TP' | 'SL' | null = null;
      if (openTrade.dir === 'BUY') {
        if (bar.low <= openTrade.sl) exitReason = 'SL';
        else if (bar.high >= openTrade.tp) exitReason = 'TP';
      } else {
        if (bar.high >= openTrade.sl) exitReason = 'SL';
        else if (bar.low <= openTrade.tp) exitReason = 'TP';
      }

      if (exitReason) {
        const pnl =
          exitReason === 'TP' ? openTrade.entryUsd * tpPct : -openTrade.entryUsd * slPct;
        equity = Math.max(0.5, equity + pnl);
        if (pnl >= 0) {
          wins += 1;
          grossProfit += pnl;
        } else {
          losses += 1;
          grossLoss += Math.abs(pnl);
        }
        if (equity > peakEquity) peakEquity = equity;
        const dd = peakEquity > 0 ? ((peakEquity - equity) / peakEquity) * 100 : 0;
        if (dd > maxDdPct) maxDdPct = dd;
        equityCurve.push(equity);
        openTrade = null;
      }
      continue;
    }

    const score = calcScore([enriched[i - 1], bar], indCfg);
    const dir: 'BUY' | 'SELL' | null =
      score.buy >= minScore &&
      score.sell <= maxOpp &&
      score.buy - score.sell >= minLead &&
      (bar.rsi === null || bar.rsi <= 75)
        ? 'BUY'
        : score.sell >= minScore &&
          score.buy <= maxOpp &&
          score.sell - score.buy >= minLead &&
          (bar.rsi === null || bar.rsi >= 25)
        ? 'SELL'
        : null;

    if (dir && bar.close > 0) {
      const alloc = calculateBalanceAllocation(
        { ...params.calcInput, balance: equity },
        bar.close
      );
      const entryUsd = Math.max(0.5, alloc.effectiveEntryUsdt);
      const sl = dir === 'BUY' ? bar.close * (1 - slPct) : bar.close * (1 + slPct);
      const tp = dir === 'BUY' ? bar.close * (1 + tpPct) : bar.close * (1 - tpPct);
      openTrade = { dir, entry: bar.close, sl, tp, entryUsd };
    }
  }

  const totalTrades = wins + losses;
  const winRatePct = totalTrades > 0 ? (wins / totalTrades) * 100 : 0;
  const netProfitUsdt = equity - startBalance;
  const netProfitPct = startBalance > 0 ? (netProfitUsdt / startBalance) * 100 : 0;
  const profitFactor =
    grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 9.99 : 0;

  const firstTs = candles[0]?.ts ?? Date.now();
  const lastTs = candles[candles.length - 1]?.ts ?? Date.now();
  const actualDaysCovered = Math.max(1, Math.round((lastTs - firstTs) / 86_400_000));

  return {
    symbol: params.symbol,
    timeframe: params.timeframe,
    months: params.months,
    actualDaysCovered,
    candlesCount: candles.length,
    minScore: params.minScore,
    indicatorPreset: params.indicatorPreset,
    indicatorLabel: preset.label,
    totalTrades,
    wins,
    losses,
    winRatePct,
    startBalance,
    endBalance: equity,
    netProfitUsdt,
    netProfitPct,
    profitFactor,
    maxDrawdownPct: maxDdPct,
    equityCurve,
  };
}

export interface BacktestPresetComparisonRow {
  title: string;
  minScore: number;
  indicatorPreset: BacktestIndicatorPresetId;
  slPct: number;
  tpPct: number;
  result: BacktestResult;
}

export function runPresetComparison(
  candles: Candle[],
  base: BacktestParams
): BacktestPresetComparisonRow[] {
  const combos: Array<{
    title: string;
    minScore: number;
    indicatorPreset: BacktestIndicatorPresetId;
    slPct: number;
    tpPct: number;
  }> = [
    { title: 'От 4/9 · EMA 9/21 · 2/4%', minScore: 4, indicatorPreset: 'std', slPct: 2, tpPct: 4 },
    { title: 'От 5/9 · EMA 9/21 · 2/4%', minScore: 5, indicatorPreset: 'std', slPct: 2, tpPct: 4 },
    { title: 'От 6/9 · EMA 9/21 · 2/4%', minScore: 6, indicatorPreset: 'std', slPct: 2, tpPct: 4 },
    { title: 'От 5/9 · Быстрые 5/13 · 1.5/3%', minScore: 5, indicatorPreset: 'fast', slPct: 1.5, tpPct: 3 },
    { title: 'От 5/9 · Плавные 12/26 · 2/6%', minScore: 5, indicatorPreset: 'slow', slPct: 2, tpPct: 6 },
    { title: 'От 4/9 · EMA 9/21 · 1/2%', minScore: 4, indicatorPreset: 'std', slPct: 1, tpPct: 2 },
  ];

  const rows = combos.map((c) => {
    const result = runHistoryBacktest(candles, {
      ...base,
      minScore: c.minScore,
      indicatorPreset: c.indicatorPreset,
      calcInput: {
        ...base.calcInput,
        stopLossPct: c.slPct,
        takeProfitPct: c.tpPct,
      },
    });
    return { ...c, result };
  });

  return rows.sort((a, b) => b.result.netProfitPct - a.result.netProfitPct);
}
