import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnalysisControls } from './components/AnalysisControls';
import { BalanceCalculator } from './components/BalanceCalculator';
import { buildFormattedSignal } from './engine/signalFormatter';
import { calculateBalanceAllocation, type BalanceCalcInput } from './types/calculator';
import {
  getInstrument,
  getInstrumentsByCategory,
  type FeedSource,
  type MarketCategory,
  type MarketDataOrigin,
} from './types/markets';
import type {
  CandleTiming,
  EnrichedCandle,
  IdealTradePick,
  IndicatorSnapshot,
  ScoreResult,
  Timeframe,
} from './types/trading';

type SectionKey = 'analysis' | 'calculator';

interface CandlesPayload {
  symbol: string;
  timeframe: Timeframe;
  network: FeedSource;
  livePrice: number;
  closedCandlesCount: number;
  candleTiming?: CandleTiming;
  candles: EnrichedCandle[];
  indicators: IndicatorSnapshot;
  score: ScoreResult;
  change24hPct: number;
  fetchedAt: string;
  source: MarketDataOrigin;
}

const TIMEFRAMES: Timeframe[] = ['1m', '5m', '15m', '30m', '1h', '4h', '1d'];

const EMPTY_SCORE: ScoreResult = {
  buy: 0,
  sell: 0,
  buyReasons: [],
  sellReasons: [],
  criteria: [],
};

const EMPTY_INDICATORS: IndicatorSnapshot = {
  ema9: null,
  ema21: null,
  rsi14: null,
  macd: null,
  macdSig: null,
};

export default function App() {
  const [activeSection, setActiveSection] = useState<SectionKey>('analysis');
  const [selectedCategory, setSelectedCategory] = useState<MarketCategory>('crypto');
  const [selectedSymbol, setSelectedSymbol] = useState<string>('BTC/USDT');
  const [selectedTimeframe, setSelectedTimeframe] = useState<Timeframe>('15m');
  const [network, setNetwork] = useState<FeedSource>('spot');

  const [calcInput, setCalcInput] = useState<BalanceCalcInput>({
    balance: 1000,
    workingSharePct: 60,
    maxTrades: 3,
    riskPct: 2,
    stopLossPct: 2,
    takeProfitPct: 4,
  });

  const [signalPayload, setSignalPayload] = useState<CandlesPayload | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [autoPicking, setAutoPicking] = useState<boolean>(false);
  const [bestPicks, setBestPicks] = useState<IdealTradePick[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [telegramSending, setTelegramSending] = useState<boolean>(false);
  const [telegramNotice, setTelegramNotice] = useState<{ ok: boolean; text: string } | null>(
    null
  );

  const activeControllerRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);
  const skipNextFetchKeyRef = useRef<string | null>(null);

  const loadSignal = useCallback(
    async (symbol: string, timeframe: Timeframe, net: FeedSource) => {
      activeControllerRef.current?.abort();
      const controller = new AbortController();
      activeControllerRef.current = controller;
      const reqId = ++requestSeqRef.current;

      setLoading(true);
      setError(null);
      try {
        const resp = await fetch(
          `/api/candles?symbol=${encodeURIComponent(symbol)}&timeframe=${encodeURIComponent(
            timeframe
          )}&network=${encodeURIComponent(net)}`,
          { signal: controller.signal }
        );
        const body = await resp.json();
        if (requestSeqRef.current !== reqId) return;
        if (!resp.ok) {
          throw new Error(body?.error || 'Не удалось загрузить рыночные данные');
        }
        setSignalPayload(body as CandlesPayload);
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
        if (requestSeqRef.current !== reqId) return;
        setError(err instanceof Error ? err.message : 'Ошибка соединения с API биржи');
      } finally {
        if (requestSeqRef.current === reqId) {
          setLoading(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    const key = `${selectedSymbol}:${selectedTimeframe}:${network}`;
    if (skipNextFetchKeyRef.current === key) {
      skipNextFetchKeyRef.current = null;
      return;
    }
    loadSignal(selectedSymbol, selectedTimeframe, network);
    return () => {
      activeControllerRef.current?.abort();
    };
  }, [loadSignal, selectedSymbol, selectedTimeframe, network]);

  // Keep dev preview server active while tab is open so Telegram bot callbacks stay responsive
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        fetch('/api/health').catch(() => {});
      }
    }, 25_000);
    return () => window.clearInterval(timer);
  }, []);

  const currentPrice = useMemo(() => {
    if (signalPayload?.livePrice && signalPayload.livePrice > 0) {
      return signalPayload.livePrice;
    }
    const arr = signalPayload?.candles ?? [];
    return arr.length > 0 ? arr[arr.length - 1].close : 0;
  }, [signalPayload]);

  const formattedSignal = useMemo(() => {
    return buildFormattedSignal({
      symbol: selectedSymbol,
      timeframe: selectedTimeframe,
      price: currentPrice,
      change24hPct: signalPayload?.change24hPct ?? 0,
      score: signalPayload?.score ?? EMPTY_SCORE,
      indicators: signalPayload?.indicators ?? EMPTY_INDICATORS,
      minScore: 4,
      stopLossPct: calcInput.stopLossPct / 100,
      takeProfitPct: calcInput.takeProfitPct / 100,
      candleTiming: signalPayload?.candleTiming,
      fetchedAt: signalPayload?.fetchedAt,
    });
  }, [
    signalPayload,
    selectedSymbol,
    selectedTimeframe,
    currentPrice,
    calcInput.stopLossPct,
    calcInput.takeProfitPct,
  ]);

  const allocation = useMemo(
    () => calculateBalanceAllocation(calcInput, currentPrice),
    [calcInput, currentPrice]
  );

  const handleSelectCategory = (cat: MarketCategory) => {
    setTelegramNotice(null);
    setSelectedCategory(cat);
    const currentInst = getInstrument(selectedSymbol);
    if (!currentInst || currentInst.category !== cat) {
      const firstInCat = getInstrumentsByCategory(cat)[0];
      if (firstInCat) {
        setSelectedSymbol(firstInCat.symbol);
      }
    }
  };

  const handleAutoPickBest = async () => {
    activeControllerRef.current?.abort();
    const reqId = ++requestSeqRef.current;
    setAutoPicking(true);
    setLoading(true);
    setError(null);
    setTelegramNotice(null);
    try {
      const resp = await fetch(
        `/api/market/best?timeframe=${encodeURIComponent(
          selectedTimeframe
        )}&network=${encodeURIComponent(network)}`
      );
      const body = (await resp.json()) as {
        best?: CandlesPayload;
        topPicks?: IdealTradePick[];
        error?: string;
      };
      if (requestSeqRef.current !== reqId) return;
      if (!resp.ok || !body.best) {
        throw new Error(body?.error || 'Не удалось подобрать лучшую сделку');
      }
      const winner = body.best;
      const inst = getInstrument(winner.symbol);
      if (inst) {
        setSelectedCategory(inst.category);
      }
      if (winner.symbol !== selectedSymbol) {
        skipNextFetchKeyRef.current = `${winner.symbol}:${selectedTimeframe}:${network}`;
      }
      setSelectedSymbol(winner.symbol);
      setBestPicks(body.topPicks ?? []);
      setSignalPayload(winner);
    } catch (err) {
      if (requestSeqRef.current !== reqId) return;
      setError(err instanceof Error ? err.message : 'Ошибка автовыбора сделки');
    } finally {
      if (requestSeqRef.current === reqId) {
        setAutoPicking(false);
        setLoading(false);
      }
    }
  };

  const handleSelectBestPick = (pick: IdealTradePick) => {
    setTelegramNotice(null);
    setSelectedCategory(pick.category);
    setSelectedSymbol(pick.symbol);
    setSelectedTimeframe(pick.timeframe);
  };

  const handleRefresh = () => {
    setTelegramNotice(null);
    loadSignal(selectedSymbol, selectedTimeframe, network);
  };

  const handleSendTelegram = async () => {
    setTelegramSending(true);
    setTelegramNotice(null);
    try {
      const resp = await fetch('/api/telegram/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: selectedSymbol,
          timeframe: selectedTimeframe,
          network,
          stopLossPct: calcInput.stopLossPct,
          takeProfitPct: calcInput.takeProfitPct,
        }),
      });
      const body = (await resp.json()) as { ok?: boolean; error?: string };
      if (!resp.ok || !body.ok) {
        throw new Error(body.error || 'Не удалось отправить сигнал в Telegram');
      }
      setTelegramNotice({
        ok: true,
        text: `Сигнал ${selectedSymbol} (${selectedTimeframe}) отправлен в Telegram.`,
      });
    } catch (err) {
      setTelegramNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Ошибка отправки в Telegram',
      });
    } finally {
      setTelegramSending(false);
    }
  };

  const footerSourceText = useMemo(() => {
    switch (signalPayload?.source) {
      case 'yahoo':
        return 'Источник: Yahoo Finance (FX / сырьё)';
      case 'bybit-linear':
        return 'Источник: Bybit (linear · FX / акции)';
      case 'bybit-spot':
        return 'Источник: Bybit (spot)';
      case 'binance-testnet':
        return 'Источник: Binance Testnet';
      case 'binance-spot':
        return 'Источник: Binance Spot';
      default:
        return 'Источник: Binance / Bybit / Yahoo Finance';
    }
  }, [signalPayload?.source]);

  return (
    <div className="min-h-screen bg-[#0B0F17] text-slate-100 flex flex-col">
      {/* Unified 3-Zone Top Bar */}
      <header className="border-b border-slate-800/80 bg-[#0B0F17]">
        <div className="max-w-4xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#analysis"
            onClick={(e) => {
              e.preventDefault();
              setActiveSection('analysis');
            }}
            className="text-lg font-bold tracking-tight text-slate-100 font-display whitespace-nowrap shrink-0"
          >
            Sober Trade
          </a>

          <nav className="flex items-center gap-6">
            <button
              type="button"
              onClick={() => setActiveSection('analysis')}
              className={`py-1 text-sm font-medium transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                activeSection === 'analysis'
                  ? 'text-slate-100 border-teal-400'
                  : 'text-slate-400 border-transparent hover:text-slate-200'
              }`}
            >
              Анализ
            </button>
            <button
              type="button"
              onClick={() => setActiveSection('calculator')}
              className={`py-1 text-sm font-medium transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                activeSection === 'calculator'
                  ? 'text-slate-100 border-teal-400'
                  : 'text-slate-400 border-transparent hover:text-slate-200'
              }`}
            >
              Калькулятор баланса
            </button>
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              disabled={loading || autoPicking}
              onClick={handleRefresh}
              className="px-4 py-2 text-xs font-medium rounded-md bg-teal-600 hover:bg-teal-500 text-white transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {loading ? 'Обновление...' : 'Обновить анализ'}
            </button>
          </div>
        </div>
      </header>

      {/* Single Unified Workspace */}
      <main className="flex-1 max-w-4xl w-full mx-auto px-6 py-6 space-y-6">
        {activeSection === 'analysis' ? (
          <AnalysisControls
            signal={formattedSignal}
            category={selectedCategory}
            network={network}
            sourceOrigin={signalPayload?.source ?? null}
            closedCandlesCount={signalPayload?.closedCandlesCount ?? 0}
            fetchedAt={signalPayload?.fetchedAt ?? null}
            allocation={allocation}
            loading={loading}
            autoPicking={autoPicking}
            bestPicks={bestPicks}
            error={error}
            telegramSending={telegramSending}
            telegramNotice={telegramNotice}
            availableTimeframes={TIMEFRAMES}
            onSelectCategory={handleSelectCategory}
            onSelectPair={(pair) => {
              setTelegramNotice(null);
              setSelectedSymbol(pair);
            }}
            onSelectTimeframe={(tf) => {
              setTelegramNotice(null);
              setBestPicks([]);
              setSelectedTimeframe(tf);
            }}
            onSelectNetwork={(net) => {
              setTelegramNotice(null);
              setBestPicks([]);
              setNetwork(net);
            }}
            onAutoPickBest={handleAutoPickBest}
            onSelectBestPick={handleSelectBestPick}
            onOpenCalculator={() => setActiveSection('calculator')}
            onSendTelegram={handleSendTelegram}
            onRetry={handleRefresh}
          />
        ) : (
          <BalanceCalculator
            symbol={selectedSymbol}
            price={currentPrice}
            input={calcInput}
            allocation={allocation}
            onChange={setCalcInput}
          />
        )}
      </main>

      <footer className="border-t border-slate-800/60 py-4 px-6">
        <div className="max-w-4xl mx-auto flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <span>Sober Trade · Анализ рынка и расчёт баланса</span>
          <span className="font-mono tabular-nums">{footerSourceText}</span>
        </div>
      </footer>
    </div>
  );
}
