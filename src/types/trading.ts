import type { FeedSource, MarketCategory, MarketDataOrigin } from './markets.ts';

export type Timeframe = '1m' | '5m' | '15m' | '30m' | '1h' | '4h' | '1d';

export type BinanceNetwork = FeedSource;

export type SignalDirection = 'BUY' | 'SELL';

export interface IndicatorConfig {
  emaFast: number;
  emaSlow: number;
  rsiPeriod: number;
  rsiOs: number;
  rsiOb: number;
  macdFast: number;
  macdSlow: number;
  macdSig: number;
}

export interface IndicatorSnapshot {
  ema9: number | null;
  ema21: number | null;
  rsi14: number | null;
  macd: number | null;
  macdSig: number | null;
}

export interface BotConfig {
  symbols: string[];
  timeframes: Timeframe[];
  riskPerTrade: number;
  stopLossPct: number;
  takeProfitPct: number;
  minScore: number;
  maxPositions: number;
  dryRun: boolean;
  indicators: IndicatorConfig;
}

export interface Candle {
  ts: number;
  closeTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  vol: number;
  isClosed: boolean;
}

export interface EnrichedCandle extends Candle {
  emaFast: number | null;
  emaSlow: number | null;
  rsi: number | null;
  macd: number | null;
  macdSig: number | null;
  macdHist: number | null;
  bbMid: number | null;
  bbUp: number | null;
  bbDn: number | null;
}

export interface ScoreCriterion {
  id: 'ema_cross' | 'trend' | 'rsi' | 'macd' | 'bollinger';
  label: string;
  maxPoints: number;
  buyPoints: number;
  sellPoints: number;
  note: string;
}

export interface ScoreResult {
  buy: number;
  sell: number;
  buyReasons: string[];
  sellReasons: string[];
  criteria: ScoreCriterion[];
}

export interface TradingSignal {
  id: string;
  symbol: string;
  timeframe: Timeframe;
  direction: SignalDirection;
  reason: string;
  timestamp: string;
  price: number;
  score: number;
  executed: boolean;
}

export interface ScanCell {
  symbol: string;
  timeframe: Timeframe;
  price: number;
  change24hPct: number;
  buyScore: number;
  sellScore: number;
  buyReasons: string[];
  sellReasons: string[];
  rsi: number | null;
  emaFast: number | null;
  emaSlow: number | null;
  macd: number | null;
  macdSig: number | null;
  bbUp: number | null;
  bbDn: number | null;
  criteria: ScoreCriterion[];
  source: MarketDataOrigin;
  updatedAt: string;
}

export interface OpenPosition {
  symbol: string;
  side: 'buy' | 'sell';
  entry: number;
  currentPrice: number;
  amount: number;
  sl: number;
  tp: number;
  unrealizedPnl: number;
  unrealizedPnlPct: number;
  time: string;
  oid: string;
  timeframe: Timeframe;
  score: number;
  reason: string;
}

export interface ClosedTrade {
  id: string;
  symbol: string;
  side: 'buy' | 'sell';
  entry: number;
  exit: number;
  amount: number;
  pnl: number;
  pnlPct: number;
  closeReason: string;
  openedAt: string;
  closedAt: string;
  oid: string;
}

export interface TelegramMessageLog {
  id: string;
  type: 'signal' | 'trade' | 'close' | 'startup' | 'error';
  title: string;
  htmlBody: string;
  timestamp: string;
  dispatched: boolean;
}

export interface BotStateResponse {
  config: BotConfig;
  balance: number;
  initialBalance: number;
  equity: number;
  realizedPnl: number;
  unrealizedPnl: number;
  winRate: number;
  openPositions: OpenPosition[];
  closedTrades: ClosedTrade[];
  signals: TradingSignal[];
  scanResults: ScanCell[];
  telegramLogs: TelegramMessageLog[];
  telegramConfigured: boolean;
  isScanning: boolean;
  lastScanAt: string | null;
  marketSource: MarketDataOrigin;
  useTestnetDefault: boolean;
}

export interface CandleTiming {
  analyzedStartTs: number;
  analyzedEndTs: number;
  analyzedClose: number;
  analyzedIsClosed: boolean;
  targetStartTs: number;
  targetEndTs: number;
  isRollingMinute?: boolean;
}

export interface IdealTradePick {
  symbol: string;
  label: string;
  category: MarketCategory;
  timeframe: Timeframe;
  direction: SignalDirection;
  buyScore: number;
  sellScore: number;
  activeScore: number;
  opposingScore: number;
  qualityScore: number;
  qualityLabel: string;
  price: number;
  change24hPct: number;
  rsi14: number | null;
  source: MarketDataOrigin;
  candleTiming: CandleTiming;
}
