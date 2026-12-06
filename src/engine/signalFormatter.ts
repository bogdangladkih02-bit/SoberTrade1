import { getInstrument } from '../types/markets.ts';
import { getPocketOtcInstrument } from './pocketOptionClient.ts';
import type {
  CandleTiming,
  IndicatorSnapshot,
  ScoreCriterion,
  ScoreResult,
  Timeframe,
} from '../types/trading.ts';

export type SignalVerdictType = 'UP' | 'DOWN' | 'NEUTRAL';

export interface FormattedSignalView {
  symbol: string;
  timeframe: Timeframe;
  timeframeLabel: string;
  price: number;
  change24hPct: number;
  verdict: SignalVerdictType;
  verdictTitle: string;
  verdictSummary: string;
  buyScore: number;
  sellScore: number;
  activeScore: number;
  upReasons: string[];
  downReasons: string[];
  criteria: ScoreCriterion[];
  indicators: IndicatorSnapshot;
  candleTiming?: CandleTiming;
  analyzedWindowText: string | null;
  targetWindowText: string | null;
  slPrice: number;
  tpPrice: number;
  timestamp: string;
  telegramText: string;
}

export const TIMEFRAME_LABELS: Record<Timeframe, string> = {
  '1m': '1 минута',
  '5m': '5 минут',
  '15m': '15 минут',
  '30m': '30 минут',
  '1h': '1 час',
  '4h': '4 часа',
  '1d': '1 день',
};

export function formatPrice(value: number, symbol?: string): string {
  if (!Number.isFinite(value) || value <= 0) return '—';
  const inst = symbol ? getInstrument(symbol) : undefined;
  const otcInst = !inst && symbol ? getPocketOtcInstrument(symbol) : undefined;
  const dec = inst?.priceDecimals ?? otcInst?.priceDecimals;
  if (dec !== undefined) {
    return value.toFixed(dec);
  }
  if (value >= 1000) {
    return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  if (value >= 10) return value.toFixed(3);
  return value.toFixed(4);
}

function nowTimeString(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatCandleWindow(
  startTs: number,
  endTs: number,
  timeframe: Timeframe,
  useUtc = false
): string {
  const s = new Date(startTs);
  const e = new Date(endTs);
  const pad = (n: number) => String(n).padStart(2, '0');

  const getD = (d: Date) => (useUtc ? d.getUTCDate() : d.getDate());
  const getM = (d: Date) => (useUtc ? d.getUTCMonth() + 1 : d.getMonth() + 1);
  const getH = (d: Date) => (useUtc ? d.getUTCHours() : d.getHours());
  const getMin = (d: Date) => (useUtc ? d.getUTCMinutes() : d.getMinutes());

  const tzSuffix = useUtc ? ' UTC' : '';

  if (timeframe === '1d') {
    return `${pad(getD(s))}.${pad(getM(s))} (${pad(getH(s))}:${pad(getMin(s))} – ${pad(
      getH(e)
    )}:${pad(getMin(e))}${tzSuffix})`;
  }

  const sameDay = getD(s) === getD(e) && getM(s) === getM(e);
  const startDay = `${pad(getD(s))}.${pad(getM(s))}`;
  const endDay = `${pad(getD(e))}.${pad(getM(e))}`;

  if (timeframe === '4h' || !sameDay) {
    return `${startDay} ${pad(getH(s))}:${pad(getMin(s))} – ${
      sameDay ? '' : `${endDay} `
    }${pad(getH(e))}:${pad(getMin(e))}${tzSuffix}`;
  }

  const ageHours = (Date.now() - startTs) / 3_600_000;
  const datePrefix = ageHours > 16 ? `${startDay} ` : '';
  return `${datePrefix}${pad(getH(s))}:${pad(getMin(s))} – ${pad(getH(e))}:${pad(
    getMin(e)
  )}${tzSuffix}`;
}

function escapeTgHtml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function buildFormattedSignal(params: {
  symbol: string;
  timeframe: Timeframe;
  price: number;
  change24hPct: number;
  score: ScoreResult;
  indicators: IndicatorSnapshot;
  minScore: number;
  stopLossPct: number;
  takeProfitPct: number;
  candleTiming?: CandleTiming;
  fetchedAt?: string;
}): FormattedSignalView {
  const {
    symbol,
    timeframe,
    price,
    change24hPct,
    score,
    indicators,
    minScore,
    stopLossPct,
    takeProfitPct,
    candleTiming,
    fetchedAt,
  } = params;

  let verdict: SignalVerdictType = 'NEUTRAL';
  if (score.buy >= minScore && score.buy > score.sell) {
    verdict = 'UP';
  } else if (score.sell >= minScore && score.sell > score.buy) {
    verdict = 'DOWN';
  } else if (score.buy >= 3 && score.buy - score.sell >= 2) {
    verdict = 'UP';
  } else if (score.sell >= 3 && score.sell - score.buy >= 2) {
    verdict = 'DOWN';
  }

  let exhaustionNote: string | null = null;
  if (verdict === 'DOWN' && indicators.rsi14 !== null && indicators.rsi14 < 25) {
    verdict = 'NEUTRAL';
    exhaustionNote = `Сильная перепроданность (RSI ${indicators.rsi14.toFixed(1)}) — продажа на самом дне опасна, высок риск отскока вверх.`;
  } else if (verdict === 'UP' && indicators.rsi14 !== null && indicators.rsi14 > 75) {
    verdict = 'NEUTRAL';
    exhaustionNote = `Сильная перекупленность (RSI ${indicators.rsi14.toFixed(1)}) — покупка на пике опасна, высок риск отката вниз.`;
  }

  const upReasons: string[] = [];
  const downReasons: string[] = [];

  for (const c of score.criteria) {
    if (c.buyPoints > 0) {
      upReasons.push(`${c.label}: ${c.note} (+${c.buyPoints})`);
    }
    if (c.sellPoints > 0) {
      downReasons.push(`${c.label}: ${c.note} (+${c.sellPoints})`);
    }
  }

  const isDown = verdict === 'DOWN';
  const slPrice = isDown ? price * (1 + stopLossPct) : price * (1 - stopLossPct);
  const tpPrice = isDown ? price * (1 - takeProfitPct) : price * (1 + takeProfitPct);

  const verdictTitle =
    verdict === 'UP'
      ? 'ПОВЫШЕНИЕ (ВВЕРХ ⬆️)'
      : verdict === 'DOWN'
      ? 'ПОНИЖЕНИЕ (ВНИЗ ⬇️)'
      : 'БОКОВИК (НЕТ ПЕРЕВЕСА)';

  const verdictSummary = exhaustionNote
    ? exhaustionNote
    : verdict === 'UP'
    ? score.buy >= minScore
      ? `Сильный сигнал на повышение (${score.buy}/9). Индикаторы подтверждают движение вверх.`
      : `Умеренный перевес в сторону повышения (${score.buy}/9). Порог сильного сигнала ${minScore}/9 пока не достигнут.`
    : verdict === 'DOWN'
    ? score.sell >= minScore
      ? `Сильный сигнал на понижение (${score.sell}/9). Индикаторы подтверждают движение вниз.`
      : `Умеренный перевес в сторону понижения (${score.sell}/9). Порог сильного сигнала ${minScore}/9 пока не достигнут.`
    : `Покупатели и продавцы примерно равны (Вверх: ${score.buy}/9, Вниз: ${score.sell}/9) — чёткого перевеса сейчас нет.`;

  const tfLabel = TIMEFRAME_LABELS[timeframe] ?? timeframe;
  const ts = fetchedAt || nowTimeString();

  const headerEmoji =
    verdict === 'UP'
      ? '🟢 ПОВЫШЕНИЕ ⬆️'
      : verdict === 'DOWN'
      ? '🔴 ПОНИЖЕНИЕ ⬇️'
      : '⚪ БОКОВИК (НЕТ ПЕРЕВЕСА)';

  const upBlock =
    upReasons.length > 0
      ? upReasons.map((r) => `  • ${escapeTgHtml(r)}`).join('\n')
      : '  • Явных сигналов на рост сейчас нет';

  const downBlock =
    downReasons.length > 0
      ? downReasons.map((r) => `  • ${escapeTgHtml(r)}`).join('\n')
      : '  • Явных сигналов на снижение сейчас нет';

  const inst = getInstrument(symbol);
  const otcInst = !inst ? getPocketOtcInstrument(symbol) : undefined;
  const quoteUnit = inst?.quoteUnit ?? otcInst?.quoteUnit ?? 'USDT';
  const titleWithLabel = otcInst
    ? `${otcInst.label} (${symbol})`
    : inst && inst.category !== 'crypto'
    ? `${symbol} (${inst.label})`
    : symbol;

  const indLine =
    indicators.ema9 !== null && indicators.ema21 !== null && indicators.rsi14 !== null
      ? `📐 EMA9: ${formatPrice(indicators.ema9, symbol)} | EMA21: ${formatPrice(
          indicators.ema21,
          symbol
        )} | RSI(14): ${indicators.rsi14.toFixed(1)}`
      : '';

  const targetsBlock =
    verdict === 'NEUTRAL'
      ? `⚖️ <b>Рекомендация:</b> Пропустить вход или выбрать другой период (порог ${minScore}/9)`
      : `🎯 <b>Цель (TP):</b> ${formatPrice(tpPrice, symbol)} ${escapeTgHtml(quoteUnit)} (${
          verdict === 'UP' ? '+' : '-'
        }${(takeProfitPct * 100).toFixed(1)}%)\n🛡️ <b>Защита (SL):</b> ${formatPrice(
          slPrice,
          symbol
        )} ${escapeTgHtml(quoteUnit)} (${verdict === 'UP' ? '-' : '+'}${(stopLossPct * 100).toFixed(1)}%)`;

  const analyzedWindowText = candleTiming
    ? formatCandleWindow(candleTiming.analyzedStartTs, candleTiming.analyzedEndTs, timeframe, false)
    : null;
  const targetWindowText = candleTiming
    ? formatCandleWindow(candleTiming.targetStartTs, candleTiming.targetEndTs, timeframe, false)
    : null;

  const tgAnalyzedWindow = candleTiming
    ? formatCandleWindow(candleTiming.analyzedStartTs, candleTiming.analyzedEndTs, timeframe, true)
    : null;
  const tgTargetWindow = candleTiming
    ? formatCandleWindow(candleTiming.targetStartTs, candleTiming.targetEndTs, timeframe, true)
    : null;

  const candleBlock = (() => {
    if (!tgAnalyzedWindow || !tgTargetWindow || !candleTiming) return '';
    if (!candleTiming.analyzedIsClosed) {
      const secsToNext = Math.max(0, Math.ceil((candleTiming.targetStartTs - Date.now()) / 1000));
      const opensIn =
        secsToNext <= 0
          ? 'сейчас'
          : secsToNext < 60
          ? `через ${secsToNext} сек`
          : secsToNext < 300
          ? `через ${Math.floor(secsToNext / 60)} мин ${secsToNext % 60} сек`
          : `через ~${Math.ceil(secsToNext / 60)} мин`;
      const analyzedLabel = candleTiming.isRollingMinute
        ? `Скользящий срез (${timeframe} по 1m)`
        : 'Текущая свеча (живой расчёт)';
      const targetLabel = candleTiming.isRollingMinute
        ? 'Прогноз с ближ. минуты'
        : 'Прогноз заранее на след. свечу';
      return (
        `🕯️ <b>${escapeTgHtml(analyzedLabel)}:</b> ${escapeTgHtml(tgAnalyzedWindow)}\n` +
        `🎯 <b>${escapeTgHtml(targetLabel)}:</b> ${escapeTgHtml(tgTargetWindow)} (откроется ${opensIn})\n`
      );
    }
    return (
      `🕯️ <b>Последняя закрытая свеча:</b> ${escapeTgHtml(
        tgAnalyzedWindow
      )} (закр. ${formatPrice(candleTiming.analyzedClose, symbol)})\n` +
      `🎯 <b>Прогноз на следующую свечу:</b> ${escapeTgHtml(tgTargetWindow)}\n`
    );
  })();

  const telegramText =
    `<b>${headerEmoji}</b>\n\n` +
    `💱 <b>Актив:</b> ${escapeTgHtml(titleWithLabel)}\n` +
    `⏱️ <b>Период:</b> ${escapeTgHtml(timeframe)} (${escapeTgHtml(tfLabel)})\n` +
    candleBlock +
    `💰 <b>Текущая цена:</b> ${formatPrice(price, symbol)} ${escapeTgHtml(quoteUnit)} (${
      change24hPct >= 0 ? '+' : ''
    }${change24hPct.toFixed(2)}% за 24ч)\n` +
    `📊 <b>Оценка:</b> Рост ${score.buy}/9 | Падение ${score.sell}/9\n` +
    (indLine ? `${escapeTgHtml(indLine)}\n\n` : '\n') +
    `📈 <b>Причины повышения:</b>\n${upBlock}\n\n` +
    `📉 <b>Причины понижения:</b>\n${downBlock}\n\n` +
    `${targetsBlock}\n` +
    `🕐 ${escapeTgHtml(ts)}`;

  return {
    symbol,
    timeframe,
    timeframeLabel: tfLabel,
    price,
    change24hPct,
    verdict,
    verdictTitle,
    verdictSummary,
    buyScore: score.buy,
    sellScore: score.sell,
    activeScore: verdict === 'DOWN' ? score.sell : score.buy,
    upReasons,
    downReasons,
    criteria: score.criteria,
    indicators,
    candleTiming,
    analyzedWindowText,
    targetWindowText,
    slPrice,
    tpPrice,
    timestamp: ts,
    telegramText,
  };
}
