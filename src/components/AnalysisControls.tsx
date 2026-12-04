import React, { useEffect, useState } from 'react';
import { ArrowDownRight, ArrowUpRight, Clock, Crosshair, Info, Minus, Send } from 'lucide-react';
import { formatPrice, type FormattedSignalView } from '../engine/signalFormatter';
import type { BalanceAllocationResult } from '../types/calculator';
import {
  getInstrument,
  getInstrumentsByCategory,
  type FeedSource,
  type MarketCategory,
  type MarketDataOrigin,
} from '../types/markets';
import type { IdealTradePick, Timeframe } from '../types/trading';

interface AnalysisControlsProps {
  signal: FormattedSignalView;
  category: MarketCategory;
  network: FeedSource;
  sourceOrigin: MarketDataOrigin | null;
  closedCandlesCount: number;
  fetchedAt: string | null;
  allocation: BalanceAllocationResult;
  loading: boolean;
  autoPicking: boolean;
  bestPicks: IdealTradePick[];
  error: string | null;
  telegramSending: boolean;
  telegramNotice: { ok: boolean; text: string } | null;
  availableTimeframes: Timeframe[];
  onSelectCategory: (cat: MarketCategory) => void;
  onSelectPair: (pair: string) => void;
  onSelectTimeframe: (tf: Timeframe) => void;
  onSelectNetwork: (network: FeedSource) => void;
  onAutoPickBest: () => void;
  onSelectBestPick: (pick: IdealTradePick) => void;
  onOpenCalculator: () => void;
  onSendTelegram: () => void;
  onRetry: () => void;
}

const AVATAR_URL = '/assets/aistudio/Gemini_Generated_Image_1grh9g1grh9g1grh_a4898799.jpg';

const CATEGORY_TABS: Array<{ id: MarketCategory; label: string }> = [
  { id: 'crypto', label: 'Криптовалюта' },
  { id: 'fx', label: 'Валютные пары' },
  { id: 'commodities', label: 'Металлы и сырьё' },
  { id: 'stocks', label: 'Акции и ETF' },
];

function originLabel(
  origin: MarketDataOrigin | null,
  fallbackFeed: FeedSource,
  category: MarketCategory
): string {
  if (origin === 'yahoo') return 'Yahoo Finance';
  if (origin === 'bybit-linear') return 'Bybit (linear)';
  if (origin === 'bybit-spot') return 'Bybit (spot)';
  if (origin === 'binance-testnet') return 'Binance Testnet';
  if (origin === 'binance-spot') return 'Binance Spot';
  if (category === 'stocks') return 'Bybit';
  if (category === 'fx' || category === 'commodities') return 'Bybit / Yahoo Finance';
  if (fallbackFeed === 'bybit') return 'Bybit';
  return fallbackFeed === 'testnet' ? 'Binance Testnet' : 'Binance Spot';
}

function getTargetCandleStatus(startTs: number, endTs: number, now: number): string {
  if (now < startTs) {
    const secs = Math.max(1, Math.ceil((startTs - now) / 1000));
    if (secs < 60) {
      return `Откроется заранее через ${secs} сек`;
    }
    if (secs < 300) {
      const m = Math.floor(secs / 60);
      const s = secs % 60;
      return s > 0 ? `Откроется через ${m} мин ${s} сек` : `Откроется через ${m} мин`;
    }
    const mins = Math.ceil(secs / 60);
    return mins > 60
      ? `Откроется через ~${Math.ceil(mins / 60)} ч`
      : `Откроется через ~${mins} мин`;
  }
  if (now >= startTs && now < endTs) {
    const secsLeft = Math.max(1, Math.ceil((endTs - now) / 1000));
    if (secsLeft < 60) {
      return `Только открылась · до закрытия ${secsLeft} сек`;
    }
    const minsLeft = Math.ceil(secsLeft / 60);
    return minsLeft > 60
      ? `Идёт сейчас · закроется через ~${Math.ceil(minsLeft / 60)} ч`
      : `Идёт сейчас · закроется через ~${minsLeft} мин`;
  }
  return 'Следующая торговая свеча';
}

export const AnalysisControls: React.FC<AnalysisControlsProps> = ({
  signal,
  category,
  network,
  sourceOrigin,
  closedCandlesCount,
  fetchedAt,
  allocation,
  loading,
  autoPicking,
  bestPicks,
  error,
  telegramSending,
  telegramNotice,
  availableTimeframes,
  onSelectCategory,
  onSelectPair,
  onSelectTimeframe,
  onSelectNetwork,
  onAutoPickBest,
  onSelectBestPick,
  onOpenCalculator,
  onSendTelegram,
  onRetry,
}) => {
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [nowTs, setNowTs] = useState(() => Date.now());

  useEffect(() => {
    const t = window.setInterval(() => setNowTs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  const isUp = !loading && signal.verdict === 'UP';
  const isDown = !loading && signal.verdict === 'DOWN';

  const ema9 = signal.indicators.ema9;
  const ema21 = signal.indicators.ema21;
  const rsi14 = signal.indicators.rsi14;
  const instrument = getInstrument(signal.symbol);
  const quoteUnit = instrument?.quoteUnit ?? 'USDT';
  const baseAsset = signal.symbol.split('/')[0] ?? signal.symbol;
  const categoryItems = getInstrumentsByCategory(category);
  const activeFeedText = originLabel(sourceOrigin, network, category);

  const frameBorderClass = loading
    ? 'border-sky-500/80'
    : isUp
    ? 'border-emerald-400/80'
    : isDown
    ? 'border-red-400/80'
    : 'border-slate-700/80';

  return (
    <div className="space-y-5">
      {/* Category, Instrument, Period, Feed Selector & Ideal Trade Auto-Pick */}
      <section className="bg-[#111827] border border-slate-800/80 rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            {!avatarFailed ? (
              <img
                src={AVATAR_URL}
                alt="Sober Trade"
                referrerPolicy="no-referrer"
                onError={() => setAvatarFailed(true)}
                className="w-11 h-11 rounded-full object-cover border border-teal-400/40 shrink-0"
              />
            ) : (
              <div className="w-11 h-11 rounded-full bg-gradient-to-br from-teal-500 to-emerald-600 flex items-center justify-center text-white font-bold text-sm shrink-0">
                ST
              </div>
            )}
            <div>
              <h1 className="text-base font-semibold text-slate-100 font-display">
                Sober Trade · Анализ направления
              </h1>
              <p className="text-xs text-slate-400 mt-0.5">
                Реальные свечи и цена: {activeFeedText}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {category === 'crypto' ? (
              <div className="flex items-center gap-1 p-1 bg-[#0B0F17] border border-slate-800 rounded-lg">
                <button
                  type="button"
                  onClick={() => onSelectNetwork('spot')}
                  className={`px-3 py-1.5 text-xs rounded-md transition-colors whitespace-nowrap ${
                    network === 'spot'
                      ? 'bg-teal-500/20 text-teal-200 font-medium'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Binance Spot
                </button>
                <button
                  type="button"
                  onClick={() => onSelectNetwork('bybit')}
                  className={`px-3 py-1.5 text-xs rounded-md transition-colors whitespace-nowrap ${
                    network === 'bybit'
                      ? 'bg-sky-500/20 text-sky-200 font-medium'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Bybit
                </button>
                <button
                  type="button"
                  onClick={() => onSelectNetwork('testnet')}
                  className={`px-3 py-1.5 text-xs rounded-md transition-colors whitespace-nowrap ${
                    network === 'testnet'
                      ? 'bg-amber-500/20 text-amber-200 font-medium'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Testnet
                </button>
              </div>
            ) : (
              <div className="px-3 py-1.5 text-xs rounded-lg bg-[#0B0F17] border border-slate-800 text-sky-200 font-medium">
                Источник: {activeFeedText}
              </div>
            )}
          </div>
        </div>

        {/* Category Tabs + Auto Pick Ideal Trade */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-b border-slate-800/70 pb-3">
          <div className="flex flex-wrap gap-1.5">
            {CATEGORY_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => onSelectCategory(tab.id)}
                className={`px-3.5 py-1.5 text-xs rounded-lg border transition-colors whitespace-nowrap ${
                  category === tab.id
                    ? 'bg-teal-500/15 border-teal-400/70 text-teal-200 font-medium'
                    : 'bg-[#0B0F17] border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={autoPicking || loading}
            onClick={onAutoPickBest}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/60 text-emerald-200 transition-colors disabled:opacity-50 whitespace-nowrap"
          >
            <Crosshair className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            {autoPicking ? 'Поиск лучшей сделки...' : 'Автовыбор идеальной сделки'}
          </button>
        </div>

        {/* Top-3 Ideal Picks Strip (visible after auto-pick) */}
        {bestPicks.length > 0 && (
          <div className="bg-[#0B0F17] border border-slate-800 rounded-xl p-3 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-300 font-medium">
                Лучшие найденные сделки на таймфрейме {signal.timeframe}
              </span>
              <span className="text-[11px] text-slate-500">
                Отбор по максимуму баллов и минимуму сигналов против
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {bestPicks.map((pick, idx) => {
                const isSelected = pick.symbol === signal.symbol && pick.timeframe === signal.timeframe;
                const isBuy = pick.direction === 'BUY';
                return (
                  <button
                    key={`${pick.symbol}-${pick.timeframe}`}
                    type="button"
                    onClick={() => onSelectBestPick(pick)}
                    className={`text-left p-2.5 rounded-lg border transition-colors ${
                      isSelected
                        ? isBuy
                          ? 'bg-emerald-500/15 border-emerald-400/70'
                          : 'bg-red-500/15 border-red-400/70'
                        : 'bg-[#111827] border-slate-800 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-mono font-semibold text-slate-100">
                        #{idx + 1} {pick.symbol}
                      </span>
                      <span
                        className={`font-semibold ${
                          isBuy ? 'text-emerald-400' : 'text-red-400'
                        }`}
                      >
                        {isBuy ? 'Покупка' : 'Продажа'}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400">
                      <span>
                        {pick.activeScore}/9 · против {pick.opposingScore}
                      </span>
                      <span>{pick.qualityLabel}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
          <div className="space-y-1.5">
            <div className="text-xs text-slate-400">
              {category === 'crypto'
                ? 'Криптопара'
                : category === 'fx'
                ? 'Валютная пара (Forex)'
                : category === 'commodities'
                ? 'Металл / сырьевой актив'
                : 'Акция / индекс (США)'}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {categoryItems.map((item) => (
                <button
                  key={item.symbol}
                  type="button"
                  onClick={() => onSelectPair(item.symbol)}
                  className={`min-h-[38px] px-3 py-1.5 text-xs rounded-lg border transition-colors whitespace-nowrap ${
                    signal.symbol === item.symbol
                      ? 'bg-teal-500/15 border-teal-400/70 text-teal-200 font-semibold'
                      : 'bg-[#0B0F17] border-slate-800 text-slate-300 hover:border-slate-700'
                  }`}
                >
                  <span className="font-mono">{item.symbol}</span>
                  {(item.category === 'stocks' || item.category === 'commodities') && (
                    <span className="text-slate-400 font-sans ml-1.5">{item.label}</span>
                  )}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-xs text-slate-400">Период (таймфрейм)</div>
            <div className="flex flex-wrap gap-1.5">
              {availableTimeframes.map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => onSelectTimeframe(tf)}
                  className={`min-h-[38px] px-3 py-1.5 text-xs font-mono rounded-lg border transition-colors whitespace-nowrap ${
                    signal.timeframe === tf
                      ? 'bg-teal-500/15 border-teal-400/70 text-teal-200 font-semibold'
                      : 'bg-[#0B0F17] border-slate-800 text-slate-300 hover:border-slate-700'
                  }`}
                >
                  {tf}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Unified Live Signal & Reasons Card */}
      <section
        className={`bg-[#111827] border-2 ${frameBorderClass} rounded-2xl p-5 space-y-5 transition-colors`}
      >
        {error ? (
          <div className="py-6 space-y-3 text-center">
            <p className="text-sm text-red-300">{error}</p>
            <button
              type="button"
              onClick={onRetry}
              className="px-4 py-2 text-xs font-medium rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 transition-colors"
            >
              Повторить запрос котировок
            </button>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-800/80">
              <div className="space-y-1.5">
                <div className="text-xs font-mono text-slate-400">
                  {signal.symbol}
                  {instrument && instrument.category !== 'crypto' ? ` (${instrument.label})` : ''}
                  {' · '}
                  {signal.timeframe} ({signal.timeframeLabel})
                  {fetchedAt ? ` · Обновлено ${fetchedAt.slice(11)}` : ''}
                  {closedCandlesCount > 0 ? ` · ${closedCandlesCount} закр. свечей` : ''}
                </div>
                <div className="flex items-center gap-2.5">
                  {loading ? (
                    <div className="flex items-center gap-3">
                      <div className="flex items-center gap-1.5" aria-hidden="true">
                        <span className="w-2 h-2 rounded-full bg-sky-400 animate-pulse" />
                        <span className="w-2.5 h-2.5 rounded-full bg-sky-500 animate-pulse" />
                        <span className="w-3 h-3 rounded-full bg-sky-400 animate-pulse" />
                      </div>
                      <h2 className="text-xl font-bold font-display text-sky-400">
                        {autoPicking ? 'ПОИСК ЛУЧШЕЙ СДЕЛКИ...' : 'АНАЛИЗ РЫНКА...'}
                      </h2>
                    </div>
                  ) : isUp ? (
                    <>
                      <ArrowUpRight className="w-6 h-6 text-emerald-400 shrink-0" />
                      <h2 className="text-xl font-bold font-display text-emerald-400">
                        ПОВЫШЕНИЕ (ПОКУПКА)
                      </h2>
                    </>
                  ) : isDown ? (
                    <>
                      <ArrowDownRight className="w-6 h-6 text-red-400 shrink-0" />
                      <h2 className="text-xl font-bold font-display text-red-400">
                        ПОНИЖЕНИЕ (ПРОДАЖА)
                      </h2>
                    </>
                  ) : (
                    <>
                      <Minus className="w-6 h-6 text-slate-400 shrink-0" />
                      <h2 className="text-xl font-bold font-display text-slate-100">
                        БОКОВИК · НЕТ ЧЁТКОГО ПЕРЕВЕСА
                      </h2>
                    </>
                  )}
                </div>
                <p className="text-xs text-slate-300 max-w-xl">{signal.verdictSummary}</p>
              </div>

              <div className="text-right font-mono tabular-nums shrink-0">
                <div className="text-xs text-slate-400">Актуальная цена</div>
                <div className="text-2xl font-bold text-slate-100 mt-0.5">
                  {loading && signal.price <= 0 ? '...' : formatPrice(signal.price, signal.symbol)}{' '}
                  <span className="text-xs font-normal text-slate-400">{quoteUnit}</span>
                </div>
                <div
                  className={`text-xs mt-0.5 ${
                    signal.change24hPct >= 0 ? 'text-emerald-400' : 'text-red-400'
                  }`}
                >
                  {signal.change24hPct >= 0 ? '+' : ''}
                  {signal.change24hPct.toFixed(2)}% за 24ч
                </div>
              </div>
            </div>

            {/* Exact Candle Timing Strip */}
            {signal.candleTiming && signal.analyzedWindowText && signal.targetWindowText && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-[#0B0F17] border border-slate-800/80 rounded-xl p-3.5 text-xs">
                <div className="flex items-start gap-2.5">
                  <Clock className="w-4 h-4 text-slate-400 mt-0.5 shrink-0" />
                  <div>
                    <div className="text-slate-400">
                      {signal.candleTiming.analyzedIsClosed
                        ? `Последняя закрытая свеча (${signal.timeframe})`
                        : signal.candleTiming.isRollingMinute
                        ? `Скользящий срез · ${signal.timeframe} по 1m`
                        : `Текущая свеча · живой расчёт (${signal.timeframe})`}
                    </div>
                    <div className="font-mono tabular-nums text-slate-100 font-semibold mt-0.5">
                      {signal.analyzedWindowText}
                    </div>
                    <div className="text-[11px] font-mono tabular-nums text-slate-400 mt-0.5">
                      {signal.candleTiming.analyzedIsClosed ? 'Цена закрытия: ' : 'Текущая цена: '}
                      {formatPrice(signal.candleTiming.analyzedClose, signal.symbol)}{' '}
                      {quoteUnit}
                    </div>
                  </div>
                </div>

                <div className="flex items-start gap-2.5 sm:border-l sm:border-slate-800/80 sm:pl-4">
                  <Crosshair className="w-4 h-4 text-teal-400 mt-0.5 shrink-0" />
                  <div>
                    <div className="text-slate-400">
                      {signal.candleTiming.isRollingMinute
                        ? `Прогноз с ближайшей минуты (${signal.timeframe})`
                        : 'Прогноз заранее на след. свечу'}
                    </div>
                    <div className="font-mono tabular-nums text-teal-300 font-semibold mt-0.5">
                      {signal.targetWindowText}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5 font-mono tabular-nums">
                      {getTargetCandleStatus(
                        signal.candleTiming.targetStartTs,
                        signal.candleTiming.targetEndTs,
                        nowTs
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Calculated EMA9, EMA21, RSI(14) & Score Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-[#0B0F17] border border-slate-800/80 rounded-xl p-3.5 text-xs">
              <div>
                <div className="text-slate-400">EMA 9</div>
                <div className="font-mono tabular-nums text-sm font-semibold text-amber-300 mt-0.5">
                  {ema9 !== null ? formatPrice(ema9, signal.symbol) : '—'}
                </div>
              </div>
              <div>
                <div className="text-slate-400">EMA 21</div>
                <div className="font-mono tabular-nums text-sm font-semibold text-sky-300 mt-0.5">
                  {ema21 !== null ? formatPrice(ema21, signal.symbol) : '—'}
                </div>
              </div>
              <div>
                <div className="text-slate-400">RSI (14)</div>
                <div
                  className={`font-mono tabular-nums text-sm font-semibold mt-0.5 ${
                    rsi14 !== null && rsi14 < 30
                      ? 'text-emerald-400'
                      : rsi14 !== null && rsi14 > 70
                      ? 'text-red-400'
                      : 'text-slate-100'
                  }`}
                >
                  {rsi14 !== null ? rsi14.toFixed(1) : '—'}
                </div>
              </div>
              <div>
                <div className="text-slate-400">Итоговый балл</div>
                <div className="font-mono tabular-nums text-sm font-semibold text-slate-100 mt-0.5">
                  <span className="text-emerald-400">{signal.buyScore}/9</span>
                  <span className="text-slate-600 mx-1.5">·</span>
                  <span className="text-red-400">{signal.sellScore}/9</span>
                </div>
              </div>
            </div>

            {/* UP & DOWN Reasons */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="bg-[#0B0F17] border border-slate-800/80 rounded-xl p-4 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-emerald-400">Причины повышения</span>
                  <span className="font-mono tabular-nums text-emerald-400">
                    {signal.buyScore}/9
                  </span>
                </div>
                {signal.upReasons.length > 0 ? (
                  <ul className="space-y-1.5 text-xs text-slate-300 leading-relaxed">
                    {signal.upReasons.map((r, i) => (
                      <li key={i}>• {r}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-slate-500">Нет активных сигналов на повышение.</p>
                )}
              </div>

              <div className="bg-[#0B0F17] border border-slate-800/80 rounded-xl p-4 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-red-400">Причины понижения</span>
                  <span className="font-mono tabular-nums text-red-400">
                    {signal.sellScore}/9
                  </span>
                </div>
                {signal.downReasons.length > 0 ? (
                  <ul className="space-y-1.5 text-xs text-slate-300 leading-relaxed">
                    {signal.downReasons.map((r, i) => (
                      <li key={i}>• {r}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-slate-500">Нет активных сигналов на понижение.</p>
                )}
              </div>
            </div>

            {/* Calculator Link & Telegram Send */}
            <div className="pt-3 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="text-slate-300 font-mono tabular-nums">
                Вход по калькулятору:{' '}
                <span className="text-teal-300 font-semibold">
                  {allocation.effectiveEntryUsdt.toFixed(2)} USDT
                </span>{' '}
                {signal.price > 0 && (
                  <span className="text-slate-400">
                    ({allocation.coinAmount.toFixed(5)} {baseAsset})
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={loading || telegramSending}
                  onClick={onSendTelegram}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0B0F17] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-medium transition-colors disabled:opacity-50 whitespace-nowrap"
                >
                  <Send className="w-3.5 h-3.5 text-teal-400" />
                  {telegramSending ? 'Отправка...' : 'Отправить в Telegram'}
                </button>
                <button
                  type="button"
                  onClick={onOpenCalculator}
                  className="text-xs font-medium text-teal-300 hover:text-teal-200 underline underline-offset-4 whitespace-nowrap"
                >
                  Настроить баланс и риск
                </button>
              </div>
            </div>

            {telegramNotice && (
              <div
                className={`text-xs px-3 py-2 rounded-lg border ${
                  telegramNotice.ok
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                    : 'bg-red-500/10 border-red-500/30 text-red-300'
                }`}
              >
                {telegramNotice.text}
              </div>
            )}

            <div className="text-[11px] text-amber-300/90 flex items-center gap-1.5">
              <Info className="w-3.5 h-3.5 text-teal-400 shrink-0" />
              <span>Информационный анализ по индикаторам, не является финансовым советом.</span>
            </div>
          </>
        )}
      </section>
    </div>
  );
};
