import 'dotenv/config';
import dns from 'node:dns';
import https from 'node:https';
import net from 'node:net';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

dns.setDefaultResultOrder('ipv4first');
if (typeof net.setDefaultAutoSelectFamily === 'function') {
  net.setDefaultAutoSelectFamily(false);
}
import {
  BACKTEST_INDICATOR_PRESETS,
  type BacktestIndicatorPresetId,
  runHistoryBacktest,
  runPresetComparison,
} from './src/engine/backtester.ts';
import { renderBacktestChartPng, renderTradeChartPng } from './src/engine/chartRenderer.ts';
import {
  calcIndicators,
  calcPositionSize,
  calcScore,
  DEFAULT_INDICATOR_CONFIG,
} from './src/engine/indicators.ts';
import {
  disconnectPocketSession,
  fetchPocketOtcCandles,
  getPocketOtcByCategory,
  getPocketOtcInstrument,
  maskPocketSsid,
  type OtcCategory,
  parsePocketSsid,
  POCKET_OTC_INSTRUMENTS,
  verifyPocketSsidConnection,
} from './src/engine/pocketOptionClient.ts';
import { buildFormattedSignal } from './src/engine/signalFormatter.ts';
import {
  type BalanceCalcInput,
  calculateBalanceAllocation,
  MIN_BALANCE_USD,
} from './src/types/calculator.ts';
import {
  getInstrument,
  getInstrumentsByCategory,
  INSTRUMENT_MAP,
  MARKET_INSTRUMENTS,
  type FeedSource,
  type MarketCategory,
  type MarketDataOrigin,
} from './src/types/markets.ts';
import type {
  BotConfig,
  BotStateResponse,
  Candle,
  CandleTiming,
  ClosedTrade,
  IdealTradePick,
  OpenPosition,
  ScanCell,
  TelegramMessageLog,
  Timeframe,
  TradingSignal,
} from './src/types/trading.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ALLOWED_SYMBOLS = new Set(MARKET_INSTRUMENTS.map((i) => i.symbol));

const ALLOWED_TIMEFRAMES = new Set<Timeframe>(['1m', '5m', '15m', '30m', '1h', '4h', '1d']);

const TIMEFRAME_MS: Record<Timeframe, number> = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
  '1d': 86_400_000,
};

function formatTimestamp(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function toBinanceSymbol(symbol: string): string {
  return symbol.replace('/', '');
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function getDefaultUseTestnet(): boolean {
  return (process.env.USE_TESTNET ?? 'false').toLowerCase() === 'true';
}

function getBinanceHosts(useTestnet: boolean): string[] {
  if (useTestnet) {
    return ['https://testnet.binance.vision'];
  }
  return ['https://data-api.binance.vision', 'https://api.binance.com'];
}

interface MarketFetchResult {
  candles: Candle[];
  livePrice: number;
  change24hPct: number;
  source: MarketDataOrigin;
  fetchedAt: string;
}

const BYBIT_INTERVAL_MAP: Record<Timeframe, string> = {
  '1m': '1',
  '5m': '5',
  '15m': '15',
  '30m': '30',
  '1h': '60',
  '4h': '240',
  '1d': 'D',
};

function formatMarketOriginLabel(source: MarketDataOrigin): string {
  switch (source) {
    case 'bybit-linear':
      return 'Bybit (linear)';
    case 'bybit-spot':
      return 'Bybit (spot)';
    case 'binance-testnet':
      return 'Binance Testnet';
    case 'yahoo':
      return 'Yahoo Finance';
    case 'pocket-option':
      return 'Pocket Option (OTC)';
    default:
      return 'Binance Spot';
  }
}

const ticker24hCache = new Map<string, { changePct: number; fetchedAt: number }>();

async function fetchBinanceKlines(
  symbol: string,
  timeframe: Timeframe,
  limit = 150,
  useTestnet = getDefaultUseTestnet()
): Promise<MarketFetchResult> {
  const bSym = toBinanceSymbol(symbol);
  const hosts = getBinanceHosts(useTestnet);
  const source: 'binance-spot' | 'binance-testnet' = useTestnet
    ? 'binance-testnet'
    : 'binance-spot';
  let lastErrMessage = 'Сервер Binance не ответил';

  for (const host of hosts) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const klinesUrl = `${host}/api/v3/klines?symbol=${encodeURIComponent(
        bSym
      )}&interval=${encodeURIComponent(timeframe)}&limit=${limit}`;

      const resp = await fetch(klinesUrl, { signal: controller.signal });
      clearTimeout(timer);

      if (!resp.ok) {
        lastErrMessage = `Binance HTTP ${resp.status}`;
        continue;
      }

      const raw = (await resp.json()) as Array<Array<string | number>>;
      if (!Array.isArray(raw) || raw.length < 30) {
        lastErrMessage = 'Недостаточно свечей в ответе Binance';
        continue;
      }

      const nowMs = Date.now();
      const candles: Candle[] = raw.map((row) => {
        const closeTime = Number(row[6]);
        return {
          ts: Number(row[0]),
          closeTime,
          open: Number(row[1]),
          high: Number(row[2]),
          low: Number(row[3]),
          close: Number(row[4]),
          vol: Number(row[5]),
          isClosed: closeTime <= nowMs,
        };
      });

      // Fetch live price concurrently
      let livePrice = candles[candles.length - 1].close;
      try {
        const pCtrl = new AbortController();
        const pTimer = setTimeout(() => pCtrl.abort(), 3000);
        const pResp = await fetch(
          `${host}/api/v3/ticker/price?symbol=${encodeURIComponent(bSym)}`,
          { signal: pCtrl.signal }
        );
        clearTimeout(pTimer);
        if (pResp.ok) {
          const pData = (await pResp.json()) as { price?: string };
          const parsed = Number(pData.price);
          if (Number.isFinite(parsed) && parsed > 0) {
            livePrice = parsed;
          }
        }
      } catch {
        // Use latest candle close if ticker/price fails transiently
      }

      // Fetch 24h price change percentage (cached 20s per network+symbol)
      const cacheKey = `${source}:${bSym}`;
      let change24hPct = 0;
      const cachedTicker = ticker24hCache.get(cacheKey);
      if (cachedTicker && Date.now() - cachedTicker.fetchedAt < 20_000) {
        change24hPct = cachedTicker.changePct;
      } else {
        try {
          const tCtrl = new AbortController();
          const tTimer = setTimeout(() => tCtrl.abort(), 3000);
          const tResp = await fetch(
            `${host}/api/v3/ticker/24hr?symbol=${encodeURIComponent(bSym)}`,
            { signal: tCtrl.signal }
          );
          clearTimeout(tTimer);
          if (tResp.ok) {
            const tData = (await tResp.json()) as { priceChangePercent?: string };
            change24hPct = Number(tData.priceChangePercent ?? 0);
            ticker24hCache.set(cacheKey, { changePct: change24hPct, fetchedAt: Date.now() });
          }
        } catch {
          const first = candles[0]?.open ?? 1;
          change24hPct = ((livePrice - first) / first) * 100;
        }
      }

      return {
        candles,
        livePrice,
        change24hPct,
        source,
        fetchedAt: formatTimestamp(),
      };
    } catch (err) {
      lastErrMessage =
        err instanceof Error && err.name === 'AbortError'
          ? 'Превышено время ожидания ответа Binance'
          : 'Ошибка сети при обращении к Binance';
    }
  }

  throw new Error(
    `Не удалось загрузить реальные котировки с ${
      useTestnet ? 'Binance Testnet' : 'Binance Spot'
    } (${lastErrMessage}).`
  );
}

async function fetchBybitKlines(
  bybitSymbol: string,
  bybitCategory: 'spot' | 'linear',
  timeframe: Timeframe,
  limit = 150
): Promise<MarketFetchResult> {
  const interval = BYBIT_INTERVAL_MAP[timeframe];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);

  try {
    const klineUrl = `https://api.bybit.com/v5/market/kline?category=${bybitCategory}&symbol=${encodeURIComponent(
      bybitSymbol
    )}&interval=${encodeURIComponent(interval)}&limit=${limit}`;
    const tickerUrl = `https://api.bybit.com/v5/market/tickers?category=${bybitCategory}&symbol=${encodeURIComponent(
      bybitSymbol
    )}`;

    const [kResp, tResp] = await Promise.all([
      fetch(klineUrl, { signal: controller.signal }),
      fetch(tickerUrl, { signal: controller.signal }).catch(() => null),
    ]);
    clearTimeout(timer);

    if (!kResp.ok) {
      throw new Error(`Bybit HTTP ${kResp.status}`);
    }

    const kJson = (await kResp.json()) as {
      retCode?: number;
      retMsg?: string;
      result?: { list?: Array<Array<string>> };
    };

    if (kJson.retCode !== 0 || !Array.isArray(kJson.result?.list) || kJson.result.list.length < 30) {
      throw new Error(kJson.retMsg || 'Недостаточно свечей в ответе Bybit');
    }

    const tfMs = TIMEFRAME_MS[timeframe];
    const nowMs = Date.now();
    // Bybit returns newest first — reverse into chronological order
    const candles: Candle[] = kJson.result.list
      .slice()
      .reverse()
      .map((row) => {
        const ts = Number(row[0]);
        const closeTime = ts + tfMs - 1;
        return {
          ts,
          closeTime,
          open: Number(row[1]),
          high: Number(row[2]),
          low: Number(row[3]),
          close: Number(row[4]),
          vol: Number(row[5]),
          isClosed: closeTime <= nowMs,
        };
      });

    let livePrice = candles[candles.length - 1].close;
    let change24hPct = 0;

    if (tResp && tResp.ok) {
      try {
        const tJson = (await tResp.json()) as {
          retCode?: number;
          result?: { list?: Array<{ lastPrice?: string; price24hPcnt?: string }> };
        };
        const tick = tJson.result?.list?.[0];
        const parsedLast = Number(tick?.lastPrice);
        if (Number.isFinite(parsedLast) && parsedLast > 0) {
          livePrice = parsedLast;
        }
        const parsedPcnt = Number(tick?.price24hPcnt);
        if (Number.isFinite(parsedPcnt)) {
          change24hPct = parsedPcnt * 100;
        }
      } catch {
        // Fallback below
      }
    }

    if (change24hPct === 0 && candles[0]?.open) {
      change24hPct = ((livePrice - candles[0].open) / candles[0].open) * 100;
    }

    return {
      candles,
      livePrice,
      change24hPct,
      source: bybitCategory === 'linear' ? 'bybit-linear' : 'bybit-spot',
      fetchedAt: formatTimestamp(),
    };
  } catch (err) {
    clearTimeout(timer);
    const reason =
      err instanceof Error && err.name === 'AbortError'
        ? 'Превышено время ожидания ответа Bybit'
        : err instanceof Error
        ? err.message
        : 'Ошибка сети при обращении к Bybit';
    throw new Error(`Не удалось загрузить реальные котировки с Bybit (${reason}).`);
  }
}

const YAHOO_RANGE_MAP: Record<Timeframe, string> = {
  '1m': '5d',
  '5m': '5d',
  '15m': '10d',
  '30m': '14d',
  '1h': '30d',
  '4h': '60d',
  '1d': '1y',
};

async function fetchYahooKlines(
  yahooSymbol: string,
  timeframe: Timeframe,
  limit = 150
): Promise<MarketFetchResult> {
  const hosts = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];
  const range = YAHOO_RANGE_MAP[timeframe] ?? '10d';
  let lastErrMessage = 'Сервер Yahoo Finance не ответил';

  for (const host of hosts) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const url = `${host}/v8/finance/chart/${encodeURIComponent(
        yahooSymbol
      )}?interval=${encodeURIComponent(timeframe)}&range=${encodeURIComponent(range)}`;
      const resp = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (!resp.ok) {
        lastErrMessage = `Yahoo HTTP ${resp.status}`;
        continue;
      }

      const json = (await resp.json()) as {
        chart?: {
          error?: { description?: string } | null;
          result?: Array<{
            meta?: {
              regularMarketPrice?: number;
              previousClose?: number;
              chartPreviousClose?: number;
            };
            timestamp?: number[];
            indicators?: {
              quote?: Array<{
                open?: Array<number | null>;
                high?: Array<number | null>;
                low?: Array<number | null>;
                close?: Array<number | null>;
                volume?: Array<number | null>;
              }>;
            };
          }>;
        };
      };

      const res = json.chart?.result?.[0];
      const timestamps = res?.timestamp ?? [];
      const quote = res?.indicators?.quote?.[0];
      if (!res || !quote || timestamps.length < 30) {
        lastErrMessage =
          json.chart?.error?.description || 'Недостаточно свечей в ответе Yahoo Finance';
        continue;
      }

      const tfMs = TIMEFRAME_MS[timeframe];
      const nowMs = Date.now();
      const byTs = new Map<number, Candle>();

      for (let i = 0; i < timestamps.length; i++) {
        const rawTs = timestamps[i];
        const open = quote.open?.[i];
        const high = quote.high?.[i];
        const low = quote.low?.[i];
        const close = quote.close?.[i];
        const vol = quote.volume?.[i] ?? 0;

        if (
          typeof rawTs !== 'number' ||
          typeof open !== 'number' ||
          typeof high !== 'number' ||
          typeof low !== 'number' ||
          typeof close !== 'number' ||
          !Number.isFinite(open) ||
          !Number.isFinite(high) ||
          !Number.isFinite(low) ||
          !Number.isFinite(close) ||
          open <= 0 ||
          close <= 0
        ) {
          continue;
        }

        const ts = rawTs * 1000;
        const closeTime = ts + tfMs - 1;
        byTs.set(ts, {
          ts,
          closeTime,
          open,
          high,
          low,
          close,
          vol: typeof vol === 'number' && Number.isFinite(vol) ? vol : 0,
          isClosed: closeTime <= nowMs,
        });
      }

      const sorted = Array.from(byTs.values()).sort((a, b) => a.ts - b.ts);
      const candles = sorted.slice(-limit);
      if (candles.length < 30) {
        lastErrMessage = 'Недостаточно валидных свечей для расчёта индикаторов';
        continue;
      }

      const meta = res.meta;
      const metaPrice = Number(meta?.regularMarketPrice);
      const livePrice =
        Number.isFinite(metaPrice) && metaPrice > 0
          ? metaPrice
          : candles[candles.length - 1].close;

      const prevRef = Number(meta?.previousClose) || Number(meta?.chartPreviousClose);
      let change24hPct = 0;
      if (Number.isFinite(prevRef) && prevRef > 0) {
        change24hPct = ((livePrice - prevRef) / prevRef) * 100;
      } else if (candles[0]?.open > 0) {
        change24hPct = ((livePrice - candles[0].open) / candles[0].open) * 100;
      }

      return {
        candles,
        livePrice,
        change24hPct,
        source: 'yahoo',
        fetchedAt: formatTimestamp(),
      };
    } catch (err) {
      clearTimeout(timer);
      lastErrMessage =
        err instanceof Error && err.name === 'AbortError'
          ? 'Превышено время ожидания Yahoo Finance'
          : 'Ошибка сети при обращении к Yahoo Finance';
    }
  }

  if (timeframe === '1d') {
    const h4 = await fetchYahooKlines(yahooSymbol, '4h', 400);
    const byDay = new Map<number, Candle>();
    const nowMs = Date.now();
    for (const bar of h4.candles) {
      const dayTs = Math.floor(bar.ts / 86_400_000) * 86_400_000;
      const closeTime = dayTs + 86_400_000 - 1;
      const existing = byDay.get(dayTs);
      if (!existing) {
        byDay.set(dayTs, {
          ts: dayTs,
          closeTime,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          vol: bar.vol,
          isClosed: closeTime <= nowMs,
        });
      } else {
        existing.high = Math.max(existing.high, bar.high);
        existing.low = Math.min(existing.low, bar.low);
        existing.close = bar.close;
        existing.vol += bar.vol;
      }
    }
    const daily = Array.from(byDay.values())
      .sort((a, b) => a.ts - b.ts)
      .slice(-limit);
    if (daily.length >= 30) {
      return {
        ...h4,
        candles: daily,
      };
    }
  }

  throw new Error(`Не удалось загрузить котировки ${yahooSymbol} (${lastErrMessage}).`);
}

const marketKlineCache = new Map<string, { data: MarketFetchResult; expiresAt: number }>();
const inflightMarketFetches = new Map<string, Promise<MarketFetchResult>>();

async function fetchMarketKlinesUncached(
  symbol: string,
  timeframe: Timeframe,
  preferredFeed: FeedSource,
  limit = 150
): Promise<MarketFetchResult> {
  const inst = getInstrument(symbol);
  if (!inst) {
    throw new Error(`Инструмент ${symbol} не поддерживается`);
  }

  // Non-crypto (FX, commodities, stocks): prefer Bybit when configured, with Yahoo fallback or direct Yahoo
  if (inst.category !== 'crypto') {
    if (inst.bybitSymbol && inst.bybitCategory) {
      try {
        return await fetchBybitKlines(inst.bybitSymbol, inst.bybitCategory, timeframe, limit);
      } catch (err) {
        if (inst.yahooSymbol) {
          return fetchYahooKlines(inst.yahooSymbol, timeframe, limit);
        }
        throw err;
      }
    }
    if (inst.yahooSymbol) {
      return fetchYahooKlines(inst.yahooSymbol, timeframe, limit);
    }
    throw new Error(`Для ${symbol} не настроен источник котировок`);
  }

  // Crypto: respect user's selected feed (Bybit, Binance Spot, or Testnet)
  if (preferredFeed === 'bybit' && inst.bybitSymbol && inst.bybitCategory) {
    return fetchBybitKlines(inst.bybitSymbol, inst.bybitCategory, timeframe, limit);
  }

  if (inst.binanceSymbol) {
    return fetchBinanceKlines(symbol, timeframe, limit, preferredFeed === 'testnet');
  }

  if (inst.bybitSymbol && inst.bybitCategory) {
    return fetchBybitKlines(inst.bybitSymbol, inst.bybitCategory, timeframe, limit);
  }

  throw new Error(`Нет доступного источника котировок для ${symbol}`);
}

async function fetchMarketKlines(
  symbol: string,
  timeframe: Timeframe,
  preferredFeed: FeedSource,
  limit = 150
): Promise<MarketFetchResult> {
  const key = `${symbol}:${timeframe}:${preferredFeed}:${limit}`;
  const now = Date.now();
  const cached = marketKlineCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.data;
  }

  const existing = inflightMarketFetches.get(key);
  if (existing) {
    return existing;
  }

  const ttlMs = timeframe === '1m' || timeframe === '5m' || timeframe === '15m' ? 12_000 : 25_000;
  const reqPromise = fetchMarketKlinesUncached(symbol, timeframe, preferredFeed, limit)
    .then((data) => {
      if (marketKlineCache.size > 150) {
        for (const [k, v] of marketKlineCache.entries()) {
          if (v.expiresAt <= Date.now()) marketKlineCache.delete(k);
        }
        if (marketKlineCache.size > 150) {
          marketKlineCache.clear();
        }
      }
      marketKlineCache.set(key, { data, expiresAt: Date.now() + ttlMs });
      return data;
    })
    .finally(() => {
      inflightMarketFetches.delete(key);
    });

  inflightMarketFetches.set(key, reqPromise);
  return reqPromise;
}

const historicalKlineCache = new Map<string, { data: MarketFetchResult; expiresAt: number }>();

async function fetchBinanceHistoryRange(
  symbol: string,
  timeframe: Timeframe,
  startMs: number,
  useTestnet = false
): Promise<MarketFetchResult> {
  const bSym = toBinanceSymbol(symbol);
  const hosts = getBinanceHosts(useTestnet);
  const source: MarketDataOrigin = useTestnet ? 'binance-testnet' : 'binance-spot';
  const tfMs = TIMEFRAME_MS[timeframe];
  const nowMs = Date.now();
  const byTs = new Map<number, Candle>();

  let endTime = nowMs;
  for (let batch = 0; batch < 6; batch++) {
    let rawBatch: Array<Array<string | number>> | null = null;
    for (const host of hosts) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 6000);
        const url = `${host}/api/v3/klines?symbol=${encodeURIComponent(
          bSym
        )}&interval=${encodeURIComponent(timeframe)}&limit=1000&endTime=${endTime}`;
        const resp = await fetch(url, { signal: controller.signal });
        clearTimeout(timer);
        if (resp.ok) {
          const parsed = (await resp.json()) as Array<Array<string | number>>;
          if (Array.isArray(parsed) && parsed.length > 0) {
            rawBatch = parsed;
            break;
          }
        }
      } catch {
        // try next host
      }
    }
    if (!rawBatch || rawBatch.length === 0) break;

    let oldestTs = Infinity;
    for (const row of rawBatch) {
      const ts = Number(row[0]);
      const closeTime = Number(row[6]);
      if (ts < oldestTs) oldestTs = ts;
      byTs.set(ts, {
        ts,
        closeTime,
        open: Number(row[1]),
        high: Number(row[2]),
        low: Number(row[3]),
        close: Number(row[4]),
        vol: Number(row[5]),
        isClosed: closeTime <= nowMs,
      });
    }
    if (oldestTs <= startMs || rawBatch.length < 950) break;
    endTime = oldestTs - tfMs;
  }

  const candles = Array.from(byTs.values())
    .filter((c) => c.ts >= startMs - tfMs * 40)
    .sort((a, b) => a.ts - b.ts);
  if (candles.length < 40) {
    throw new Error(`Недостаточно исторических свечей Binance для ${symbol}`);
  }
  const first = candles[0].open || 1;
  const lastClose = candles[candles.length - 1].close;
  return {
    candles,
    livePrice: lastClose,
    change24hPct: ((lastClose - first) / first) * 100,
    source,
    fetchedAt: formatTimestamp(),
  };
}

async function fetchBybitHistoryRange(
  bybitSymbol: string,
  bybitCategory: 'spot' | 'linear',
  timeframe: Timeframe,
  startMs: number
): Promise<MarketFetchResult> {
  const interval = BYBIT_INTERVAL_MAP[timeframe];
  const tfMs = TIMEFRAME_MS[timeframe];
  const nowMs = Date.now();
  const byTs = new Map<number, Candle>();

  let endTime = nowMs;
  for (let batch = 0; batch < 6; batch++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const url = `https://api.bybit.com/v5/market/kline?category=${bybitCategory}&symbol=${encodeURIComponent(
        bybitSymbol
      )}&interval=${encodeURIComponent(interval)}&limit=1000&end=${endTime}`;
      const resp = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (!resp.ok) break;
      const json = (await resp.json()) as {
        retCode?: number;
        result?: { list?: Array<Array<string>> };
      };
      const list = json.result?.list;
      if (json.retCode !== 0 || !Array.isArray(list) || list.length === 0) break;

      let oldestTs = Infinity;
      for (const row of list) {
        const ts = Number(row[0]);
        const closeTime = ts + tfMs - 1;
        if (ts < oldestTs) oldestTs = ts;
        byTs.set(ts, {
          ts,
          closeTime,
          open: Number(row[1]),
          high: Number(row[2]),
          low: Number(row[3]),
          close: Number(row[4]),
          vol: Number(row[5]),
          isClosed: closeTime <= nowMs,
        });
      }
      if (oldestTs <= startMs || list.length < 950) break;
      endTime = oldestTs - tfMs;
    } catch {
      clearTimeout(timer);
      break;
    }
  }

  const candles = Array.from(byTs.values())
    .filter((c) => c.ts >= startMs - tfMs * 40)
    .sort((a, b) => a.ts - b.ts);
  if (candles.length < 40) {
    throw new Error(`Недостаточно исторических свечей Bybit для ${bybitSymbol}`);
  }
  const first = candles[0].open || 1;
  const lastClose = candles[candles.length - 1].close;
  return {
    candles,
    livePrice: lastClose,
    change24hPct: ((lastClose - first) / first) * 100,
    source: bybitCategory === 'linear' ? 'bybit-linear' : 'bybit-spot',
    fetchedAt: formatTimestamp(),
  };
}

async function fetchYahooHistoryRange(
  yahooSymbol: string,
  timeframe: Timeframe,
  months: 3 | 6
): Promise<MarketFetchResult> {
  const hosts = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];
  const range =
    timeframe === '15m' || timeframe === '30m'
      ? '60d'
      : months >= 6
      ? '1y'
      : '6mo';
  const tfMs = TIMEFRAME_MS[timeframe];
  const cutoffMs = Date.now() - months * 30 * 86_400_000 - tfMs * 40;

  for (const host of hosts) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const url = `${host}/v8/finance/chart/${encodeURIComponent(
        yahooSymbol
      )}?interval=${encodeURIComponent(timeframe)}&range=${encodeURIComponent(range)}`;
      const resp = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!resp.ok) continue;

      const json = (await resp.json()) as {
        chart?: {
          result?: Array<{
            timestamp?: number[];
            indicators?: {
              quote?: Array<{
                open?: Array<number | null>;
                high?: Array<number | null>;
                low?: Array<number | null>;
                close?: Array<number | null>;
                volume?: Array<number | null>;
              }>;
            };
          }>;
        };
      };
      const res = json.chart?.result?.[0];
      const timestamps = res?.timestamp ?? [];
      const quote = res?.indicators?.quote?.[0];
      if (!res || !quote || timestamps.length < 40) continue;

      const nowMs = Date.now();
      const byTs = new Map<number, Candle>();
      for (let i = 0; i < timestamps.length; i++) {
        const rawTs = timestamps[i];
        const open = quote.open?.[i];
        const high = quote.high?.[i];
        const low = quote.low?.[i];
        const close = quote.close?.[i];
        const vol = quote.volume?.[i] ?? 0;
        if (
          typeof rawTs !== 'number' ||
          typeof open !== 'number' ||
          typeof high !== 'number' ||
          typeof low !== 'number' ||
          typeof close !== 'number' ||
          open <= 0 ||
          close <= 0
        ) {
          continue;
        }
        const ts = rawTs * 1000;
        if (ts < cutoffMs) continue;
        const closeTime = ts + tfMs - 1;
        byTs.set(ts, {
          ts,
          closeTime,
          open,
          high,
          low,
          close,
          vol: typeof vol === 'number' && Number.isFinite(vol) ? vol : 0,
          isClosed: closeTime <= nowMs,
        });
      }
      const candles = Array.from(byTs.values()).sort((a, b) => a.ts - b.ts);
      if (candles.length < 40) continue;

      const first = candles[0].open || 1;
      const lastClose = candles[candles.length - 1].close;
      return {
        candles,
        livePrice: lastClose,
        change24hPct: ((lastClose - first) / first) * 100,
        source: 'yahoo',
        fetchedAt: formatTimestamp(),
      };
    } catch {
      clearTimeout(timer);
    }
  }
  throw new Error(`Не удалось загрузить историю Yahoo Finance для ${yahooSymbol}`);
}

async function fetchHistoricalKlines(
  symbol: string,
  timeframe: Timeframe,
  preferredFeed: FeedSource,
  months: 3 | 6
): Promise<MarketFetchResult> {
  const effectiveTf: Timeframe = timeframe === '1m' || timeframe === '5m' ? '15m' : timeframe;
  const key = `${symbol}:${effectiveTf}:${preferredFeed}:${months}m`;
  const cached = historicalKlineCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const inst = getInstrument(symbol);
  if (!inst) throw new Error(`Инструмент ${symbol} не поддерживается`);
  const startMs = Date.now() - months * 30 * 86_400_000;

  let result: MarketFetchResult;
  if (inst.category !== 'crypto') {
    if (inst.bybitSymbol && inst.bybitCategory) {
      try {
        result = await fetchBybitHistoryRange(
          inst.bybitSymbol,
          inst.bybitCategory,
          effectiveTf,
          startMs
        );
      } catch (err) {
        if (inst.yahooSymbol) {
          result = await fetchYahooHistoryRange(inst.yahooSymbol, effectiveTf, months);
        } else {
          throw err;
        }
      }
    } else if (inst.yahooSymbol) {
      result = await fetchYahooHistoryRange(inst.yahooSymbol, effectiveTf, months);
    } else {
      throw new Error(`Для ${symbol} нет источника истории`);
    }
  } else if (preferredFeed === 'bybit' && inst.bybitSymbol && inst.bybitCategory) {
    result = await fetchBybitHistoryRange(
      inst.bybitSymbol,
      inst.bybitCategory,
      effectiveTf,
      startMs
    );
  } else if (inst.binanceSymbol) {
    result = await fetchBinanceHistoryRange(
      symbol,
      effectiveTf,
      startMs,
      preferredFeed === 'testnet'
    );
  } else if (inst.bybitSymbol && inst.bybitCategory) {
    result = await fetchBybitHistoryRange(
      inst.bybitSymbol,
      inst.bybitCategory,
      effectiveTf,
      startMs
    );
  } else {
    throw new Error(`Нет источника истории для ${symbol}`);
  }

  if (historicalKlineCache.size > 30) {
    historicalKlineCache.clear();
  }
  historicalKlineCache.set(key, { data: result, expiresAt: Date.now() + 120_000 });
  return result;
}

async function fetchLatestPrice(
  symbol: string,
  useTestnet = getDefaultUseTestnet()
): Promise<{ price: number; source: MarketDataOrigin }> {
  const bSym = toBinanceSymbol(symbol);
  const hosts = getBinanceHosts(useTestnet);
  const source: 'binance-spot' | 'binance-testnet' = useTestnet
    ? 'binance-testnet'
    : 'binance-spot';

  for (const host of hosts) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      const resp = await fetch(`${host}/api/v3/ticker/price?symbol=${encodeURIComponent(bSym)}`, {
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!resp.ok) continue;
      const data = (await resp.json()) as { price?: string };
      const parsed = Number(data.price);
      if (Number.isFinite(parsed) && parsed > 0) {
        return { price: parsed, source };
      }
    } catch {
      // Try next host
    }
  }

  throw new Error(`Не удалось получить актуальную цену ${symbol} с Binance`);
}

class BotRuntime {
  config: BotConfig = {
    symbols: ['BTC/USDT', 'ETH/USDT', 'BNB/USDT', 'SOL/USDT', 'TON/USDT', 'XRP/USDT'],
    timeframes: ['15m', '1h'],
    riskPerTrade: 0.02,
    stopLossPct: 0.02,
    takeProfitPct: 0.04,
    minScore: 4,
    maxPositions: 3,
    dryRun: true,
    indicators: { ...DEFAULT_INDICATOR_CONFIG },
  };

  initialBalance = 10000;
  balance = 10000;
  openPositions = new Map<string, OpenPosition>();
  closedTrades: ClosedTrade[] = [];
  signals: TradingSignal[] = [];
  scanResults: ScanCell[] = [];
  telegramLogs: TelegramMessageLog[] = [];
  isScanning = false;
  lastScanAt: string | null = null;
  marketSource: MarketDataOrigin = getDefaultUseTestnet()
    ? 'binance-testnet'
    : 'binance-spot';

  constructor() {
    this.logTelegram(
      'startup',
      'Бот инициализирован',
      `<b>🤖 БОТ ЗАПУЩЕН</b>\n\n📊 Пары: ${this.config.symbols.join(', ')}\n⏱️ ТФ: ${this.config.timeframes.join(
        ', '
      )}\n💼 Баланс: ${this.balance.toFixed(2)} USDT\n🎯 Мин.балл: ${
        this.config.minScore
      }/9\n📏 Риск: ${(this.config.riskPerTrade * 100).toFixed(1)}% | SL: ${(
        this.config.stopLossPct * 100
      ).toFixed(1)}% | TP: ${(this.config.takeProfitPct * 100).toFixed(1)}%\n\n🧪 СИМУЛЯЦИЯ`,
      false
    );
  }

  isTelegramConfigured(): boolean {
    return Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID);
  }

  async dispatchTelegram(
    text: string,
    reply_markup?: Record<string, unknown>
  ): Promise<boolean> {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    const chatId = process.env.TELEGRAM_CHAT_ID;
    if (!token || !chatId) return false;

    try {
      const res = await tgApiCall(
        token,
        'sendMessage',
        {
          chat_id: chatId,
          text,
          parse_mode: 'HTML',
          ...(reply_markup ? { reply_markup } : {}),
        },
        6000
      );
      if (res.ok) return true;
      console.error('Telegram dispatch error:', res.error_code, res.description);
      if (res.description?.includes("can't parse entities")) {
        const plain = text.replace(/<[^>]+>/g, '');
        const fallbackRes = await tgApiCall(
          token,
          'sendMessage',
          {
            chat_id: chatId,
            text: plain,
            ...(reply_markup ? { reply_markup } : {}),
          },
          6000
        );
        return fallbackRes.ok;
      }
      return false;
    } catch (err) {
      console.error('Telegram dispatch network error:', err);
      return false;
    }
  }

  logTelegram(
    type: TelegramMessageLog['type'],
    title: string,
    htmlBody: string,
    dispatched: boolean
  ) {
    this.telegramLogs.unshift({
      id: `tg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      type,
      title,
      htmlBody,
      timestamp: formatTimestamp(),
      dispatched,
    });
    if (this.telegramLogs.length > 60) {
      this.telegramLogs.length = 60;
    }
  }

  async checkPositions(latestPrices: Map<string, number>) {
    for (const [sym, pos] of Array.from(this.openPositions.entries())) {
      const fetched = latestPrices.has(sym)
        ? { price: latestPrices.get(sym)! }
        : await fetchLatestPrice(sym);
      const cp = fetched.price;
      pos.currentPrice = cp;
      const pnl = pos.side === 'buy' ? (cp - pos.entry) * pos.amount : (pos.entry - cp) * pos.amount;
      const notional = pos.entry * pos.amount;
      pos.unrealizedPnl = pnl;
      pos.unrealizedPnlPct = notional > 0 ? (pnl / notional) * 100 : 0;

      let closeReason: string | null = null;
      if (pos.side === 'buy') {
        if (cp <= pos.sl) closeReason = '🛑 Стоп-лосс';
        else if (cp >= pos.tp) closeReason = '🎯 Тейк-профит';
      } else {
        if (cp >= pos.sl) closeReason = '🛑 Стоп-лосс';
        else if (cp <= pos.tp) closeReason = '🎯 Тейк-профит';
      }

      if (closeReason) {
        await this.closePosition(sym, cp, closeReason);
      }
    }
  }

  async closePosition(symbol: string, exitPrice?: number, reason = '🔒 Закрыто вручную'): Promise<ClosedTrade | null> {
    const pos = this.openPositions.get(symbol);
    if (!pos) return null;

    const cp = exitPrice ?? (await fetchLatestPrice(symbol)).price;
    const pnl = pos.side === 'buy' ? (cp - pos.entry) * pos.amount : (pos.entry - cp) * pos.amount;
    const notional = pos.entry * pos.amount;
    const pnlPct = notional > 0 ? (pnl / notional) * 100 : 0;

    this.balance += pnl;
    const closed: ClosedTrade = {
      id: `tr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      symbol,
      side: pos.side,
      entry: pos.entry,
      exit: cp,
      amount: pos.amount,
      pnl,
      pnlPct,
      closeReason: reason,
      openedAt: pos.time,
      closedAt: formatTimestamp(),
      oid: pos.oid,
    };

    this.closedTrades.unshift(closed);
    if (this.closedTrades.length > 100) this.closedTrades.length = 100;
    this.openPositions.delete(symbol);

    const emoji = pnl > 0 ? '✅' : '❌';
    const msg =
      `${emoji} <b>ЗАКРЫТО</b> ${symbol}\n` +
      `Вход: ${pos.entry.toFixed(4)} → Выход: ${cp.toFixed(4)}\n` +
      `PnL: ${pnl >= 0 ? '+' : ''}${pnl.toFixed(4)} USDT | ${reason}`;
    const dispatched = await this.dispatchTelegram(msg);
    this.logTelegram('close', `${symbol} закрыта (${reason})`, msg, dispatched);

    if (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID) {
      fetchMarketKlines(symbol, pos.timeframe, getDefaultUseTestnet() ? 'testnet' : 'spot', 90)
        .then((mkt) => {
          const enriched = calcIndicators(mkt.candles, this.config.indicators);
          const png = renderTradeChartPng({
            symbol,
            timeframe: pos.timeframe,
            candles: enriched,
            mode: 'EXIT',
            direction: pos.side === 'buy' ? 'BUY' : 'SELL',
            entryPrice: pos.entry,
            exitPrice: cp,
            exitTs: Date.now(),
            slPrice: pos.sl,
            tpPrice: pos.tp,
            pnlUsdt: pnl,
            pnlPct,
          });
          return tgSendPhoto(
            process.env.TELEGRAM_BOT_TOKEN!,
            process.env.TELEGRAM_CHAT_ID!,
            png,
            `${emoji} ВЫХОД ${symbol} (${pos.timeframe}) · PnL ${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)} USDT (${pnlPct >= 0 ? '+' : ''}${pnlPct.toFixed(2)}%)`
          );
        })
        .catch(() => {});
    }

    return closed;
  }

  async executeTrade(signal: TradingSignal): Promise<OpenPosition | null> {
    if (this.openPositions.has(signal.symbol)) return null;
    if (this.openPositions.size >= this.config.maxPositions) return null;

    const amount = calcPositionSize(
      this.balance,
      signal.price,
      this.config.riskPerTrade,
      this.config.stopLossPct
    );
    if (amount <= 0) return null;

    const side = signal.direction === 'BUY' ? 'buy' : 'sell';
    const sl =
      signal.price *
      (side === 'buy' ? 1 - this.config.stopLossPct : 1 + this.config.stopLossPct);
    const tp =
      signal.price *
      (side === 'buy' ? 1 + this.config.takeProfitPct : 1 - this.config.takeProfitPct);

    const oid = `DRY_${Date.now().toString().slice(-6)}`;
    const pos: OpenPosition = {
      symbol: signal.symbol,
      side,
      entry: signal.price,
      currentPrice: signal.price,
      amount,
      sl,
      tp,
      unrealizedPnl: 0,
      unrealizedPnlPct: 0,
      time: formatTimestamp(),
      oid,
      timeframe: signal.timeframe,
      score: signal.score,
      reason: signal.reason,
    };

    this.openPositions.set(signal.symbol, pos);
    signal.executed = true;

    const msg =
      `✅ <b>СДЕЛКА ИСПОЛНЕНА</b>\n\n` +
      `📊 ${signal.symbol} | ${side === 'buy' ? 'ПОКУПКА' : 'ПРОДАЖА'}\n` +
      `💰 Цена: ${signal.price.toFixed(4)} | 📦 Объем: ${amount.toFixed(6)}\n` +
      `🆔 Ордер: ${oid}`;
    const dispatched = await this.dispatchTelegram(msg);
    this.logTelegram('trade', `${signal.symbol} ${side === 'buy' ? 'ПОКУПКА' : 'ПРОДАЖА'}`, msg, dispatched);

    if (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID) {
      fetchMarketKlines(
        signal.symbol,
        signal.timeframe,
        getDefaultUseTestnet() ? 'testnet' : 'spot',
        90
      )
        .then((mkt) => {
          const enriched = calcIndicators(mkt.candles, this.config.indicators);
          const png = renderTradeChartPng({
            symbol: signal.symbol,
            timeframe: signal.timeframe,
            candles: enriched,
            mode: 'ENTRY',
            direction: signal.direction,
            entryPrice: signal.price,
            entryTs: Date.now(),
            slPrice: sl,
            tpPrice: tp,
            scoreLabel: `SCORE ${signal.score}/9`,
          });
          return tgSendPhoto(
            process.env.TELEGRAM_BOT_TOKEN!,
            process.env.TELEGRAM_CHAT_ID!,
            png,
            `📈 ВХОД ${signal.symbol} (${signal.timeframe}) · ${side === 'buy' ? 'BUY' : 'SELL'} @ ${signal.price.toFixed(4)}`
          );
        })
        .catch(() => {});
    }

    return pos;
  }

  async runScan(
    useTestnet = getDefaultUseTestnet(),
    notifyTelegram = true
  ): Promise<BotStateResponse> {
    if (this.isScanning) return this.getState();
    this.isScanning = true;

    try {
      const cells: ScanCell[] = [];
      const latestPrices = new Map<string, number>();

      const tasks: Array<Promise<void>> = [];
      for (const symbol of this.config.symbols) {
        for (const tf of this.config.timeframes) {
          tasks.push(
            (async () => {
              try {
                const market = await fetchBinanceKlines(symbol, tf, 150, useTestnet);
                const closedOnly = market.candles.filter((c) => c.isClosed);
                const analysisSet = closedOnly.length >= 30 ? closedOnly : market.candles;
                const enriched = calcIndicators(analysisSet, this.config.indicators);
                const score = calcScore(enriched, this.config.indicators);
                const last = enriched[enriched.length - 1];
                const price = market.livePrice || last?.close || 0;
                latestPrices.set(symbol, price);

                const nowTs = market.fetchedAt;
                cells.push({
                  symbol,
                  timeframe: tf,
                  price,
                  change24hPct: market.change24hPct,
                  buyScore: score.buy,
                  sellScore: score.sell,
                  buyReasons: score.buyReasons,
                  sellReasons: score.sellReasons,
                  rsi: last?.rsi ?? null,
                  emaFast: last?.emaFast ?? null,
                  emaSlow: last?.emaSlow ?? null,
                  macd: last?.macd ?? null,
                  macdSig: last?.macdSig ?? null,
                  bbUp: last?.bbUp ?? null,
                  bbDn: last?.bbDn ?? null,
                  criteria: score.criteria,
                  source: market.source,
                  updatedAt: nowTs,
                });

                const candidates: Array<{ dir: 'BUY' | 'SELL'; sc: number; reasons: string[] }> = [];
                if (score.buy >= this.config.minScore) {
                  candidates.push({ dir: 'BUY', sc: score.buy, reasons: score.buyReasons });
                }
                if (score.sell >= this.config.minScore) {
                  candidates.push({ dir: 'SELL', sc: score.sell, reasons: score.sellReasons });
                }

                for (const cand of candidates) {
                  const sig: TradingSignal = {
                    id: `sig_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                    symbol,
                    timeframe: tf,
                    direction: cand.dir,
                    reason: cand.reasons.join(' | '),
                    timestamp: nowTs,
                    price,
                    score: cand.sc,
                    executed: false,
                  };

                  const icon = sig.direction === 'BUY' ? '🟢 ВВЕРХ ⬆️' : '🔴 ВНИЗ ⬇️';
                  const tgMsg =
                    `<b>${icon}</b>\n\n` +
                    `📊 <b>Пара:</b> ${sig.symbol}\n` +
                    `⏱️ <b>ТФ:</b> ${sig.timeframe}\n` +
                    `💰 <b>Цена:</b> ${sig.price.toFixed(4)}\n` +
                    `🎯 <b>Балл:</b> ${sig.score}/9\n` +
                    `📝 <b>Причина:</b> ${sig.reason}\n` +
                    `🕐 ${sig.timestamp}`;

                  const dispatched = notifyTelegram
                    ? await this.dispatchTelegram(tgMsg)
                    : false;
                  this.logTelegram(
                    'signal',
                    `${sig.direction} ${sig.symbol} (${sig.timeframe}) · ${sig.score}/9`,
                    tgMsg,
                    dispatched
                  );

                  if (notifyTelegram) {
                    await this.executeTrade(sig);
                  }
                  this.signals.unshift(sig);
                  if (this.signals.length > 80) this.signals.length = 80;
                }
              } catch {
                // Skip failed symbol cleanly without breaking remaining scan
              }
            })()
          );
        }
      }

      await Promise.all(tasks);

      cells.sort((a, b) => {
        const sDiff = this.config.symbols.indexOf(a.symbol) - this.config.symbols.indexOf(b.symbol);
        if (sDiff !== 0) return sDiff;
        return this.config.timeframes.indexOf(a.timeframe) - this.config.timeframes.indexOf(b.timeframe);
      });

      this.scanResults = cells;
      this.marketSource = useTestnet ? 'binance-testnet' : 'binance-spot';
      this.lastScanAt = formatTimestamp();

      await this.checkPositions(latestPrices);
      return this.getState();
    } finally {
      this.isScanning = false;
    }
  }

  getState(): BotStateResponse {
    const openArr = Array.from(this.openPositions.values());
    const unrealizedPnl = openArr.reduce((acc, p) => acc + p.unrealizedPnl, 0);
    const realizedPnl = this.closedTrades.reduce((acc, t) => acc + t.pnl, 0);
    const wins = this.closedTrades.filter((t) => t.pnl > 0).length;
    const winRate = this.closedTrades.length > 0 ? (wins / this.closedTrades.length) * 100 : 0;

    return {
      config: this.config,
      balance: this.balance,
      initialBalance: this.initialBalance,
      equity: this.balance + unrealizedPnl,
      realizedPnl,
      unrealizedPnl,
      winRate,
      openPositions: openArr,
      closedTrades: this.closedTrades,
      signals: this.signals,
      scanResults: this.scanResults,
      telegramLogs: this.telegramLogs,
      telegramConfigured: this.isTelegramConfigured(),
      isScanning: this.isScanning,
      lastScanAt: this.lastScanAt,
      marketSource: this.marketSource,
      useTestnetDefault: getDefaultUseTestnet(),
    };
  }
}

const bot = new BotRuntime();

const TG_TIMEFRAMES: Timeframe[] = ['1m', '5m', '15m', '30m', '1h', '4h', '1d'];

interface IdealBroadcastState {
  enabled: boolean;
  timeframe: Timeframe;
  minScore: number;
  symbols: string[];
  lastScanKey: number;
  lastSentBySymbol: Record<string, { dir: 'BUY' | 'SELL'; sentAt: number }>;
}

type BestPickScope = 'all' | 'custom' | MarketCategory;

interface TgTrackedTrade {
  id: string;
  symbol: string;
  timeframe: Timeframe;
  direction: 'BUY' | 'SELL';
  entryPrice: number;
  slPrice: number;
  tpPrice: number;
  entryUsd: number;
  openedAtTs: number;
  lastCheckedTs?: number;
}

interface TgBacktestPrefs {
  symbol: string;
  timeframe: Timeframe;
  months: 3 | 6;
  minScore: number;
  indicatorPreset: BacktestIndicatorPresetId;
}

interface TgUserCalcState {
  input: BalanceCalcInput;
  network: FeedSource;
  bestScope: BestPickScope;
  sendChartScreenshots: boolean;
  awaitingInput: 'calc_balance' | 'pocket_ssid' | null;
  pocketOptionSsid: string | null;
  otcTimeframe: Timeframe;
  trackedTrades: TgTrackedTrade[];
  backtest: TgBacktestPrefs;
  watch: {
    enabled: boolean;
    symbol: string;
    timeframe: Timeframe;
    lastNotifiedTargetTs: number;
  };
  idealBroadcast: IdealBroadcastState;
}

const ALL_MARKET_SYMBOLS = MARKET_INSTRUMENTS.map((i) => i.symbol);
const TG_STATE_FILE = path.resolve(__dirname, 'tg-state.json');
const tgChatStates = new Map<string, TgUserCalcState>();
let saveTgStateTimer: ReturnType<typeof setTimeout> | null = null;

function isValidBestScope(val: unknown): val is BestPickScope {
  return (
    val === 'all' ||
    val === 'custom' ||
    val === 'crypto' ||
    val === 'fx' ||
    val === 'commodities' ||
    val === 'stocks'
  );
}

function createDefaultTgState(): TgUserCalcState {
  const envSsid = process.env.POCKET_OPTION_SSID?.trim() || '';
  const validEnvSsid = envSsid && parsePocketSsid(envSsid) ? envSsid : null;
  return {
    input: {
      balance: 100,
      workingSharePct: 60,
      maxTrades: 3,
      riskPct: 2,
      stopLossPct: 2,
      takeProfitPct: 4,
    },
    network: 'spot',
    bestScope: 'all',
    sendChartScreenshots: true,
    awaitingInput: null,
    pocketOptionSsid: validEnvSsid,
    otcTimeframe: '1m',
    trackedTrades: [],
    backtest: {
      symbol: 'BTC/USDT',
      timeframe: '1h',
      months: 3,
      minScore: 5,
      indicatorPreset: 'std',
    },
    watch: {
      enabled: false,
      symbol: 'BTC/USDT',
      timeframe: '1m',
      lastNotifiedTargetTs: 0,
    },
    idealBroadcast: {
      enabled: false,
      timeframe: '5m',
      minScore: 5,
      symbols: [...ALL_MARKET_SYMBOLS],
      lastScanKey: 0,
      lastSentBySymbol: {},
    },
  };
}

function scheduleSaveTgChatStates() {
  if (saveTgStateTimer) clearTimeout(saveTgStateTimer);
  saveTgStateTimer = setTimeout(() => {
    try {
      const serializable: Record<string, TgUserCalcState> = {};
      for (const [k, v] of tgChatStates.entries()) {
        serializable[k] = v;
      }
      fs.writeFileSync(TG_STATE_FILE, JSON.stringify(serializable, null, 2), 'utf8');
    } catch {
      // Ignore write failures on read-only filesystems
    }
  }, 250);
}

function loadTgChatStates() {
  try {
    if (!fs.existsSync(TG_STATE_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(TG_STATE_FILE, 'utf8')) as Record<
      string,
      Partial<TgUserCalcState>
    >;
    if (!raw || typeof raw !== 'object') return;
    for (const [chatId, saved] of Object.entries(raw)) {
      if (!saved || typeof saved !== 'object') continue;
      const def = createDefaultTgState();
      const ib = saved.idealBroadcast;
      const savedSyms = Array.isArray(ib?.symbols)
        ? ib.symbols.filter((s): s is string => ALLOWED_SYMBOLS.has(s))
        : def.idealBroadcast.symbols;
      const ibTf =
        ib?.timeframe && ALLOWED_TIMEFRAMES.has(ib.timeframe)
          ? ib.timeframe
          : def.idealBroadcast.timeframe;
      const minScore =
        typeof ib?.minScore === 'number' && [4, 5, 6].includes(ib.minScore) ? ib.minScore : 5;
      const wTf =
        saved.watch?.timeframe && ALLOWED_TIMEFRAMES.has(saved.watch.timeframe)
          ? saved.watch.timeframe
          : def.watch.timeframe;
      const wSym =
        saved.watch?.symbol &&
        (ALLOWED_SYMBOLS.has(saved.watch.symbol) || Boolean(getPocketOtcInstrument(saved.watch.symbol)))
          ? saved.watch.symbol
          : def.watch.symbol;

      const btSaved = saved.backtest;
      const btSym =
        btSaved?.symbol && ALLOWED_SYMBOLS.has(btSaved.symbol)
          ? btSaved.symbol
          : def.backtest.symbol;
      const btTf =
        btSaved?.timeframe && ALLOWED_TIMEFRAMES.has(btSaved.timeframe)
          ? btSaved.timeframe
          : def.backtest.timeframe;
      const btMonths: 3 | 6 = btSaved?.months === 6 ? 6 : 3;
      const btMin =
        typeof btSaved?.minScore === 'number' && [4, 5, 6].includes(btSaved.minScore)
          ? btSaved.minScore
          : def.backtest.minScore;
      const btPreset: BacktestIndicatorPresetId =
        btSaved?.indicatorPreset === 'fast' || btSaved?.indicatorPreset === 'slow'
          ? btSaved.indicatorPreset
          : 'std';

      const trackedTrades = Array.isArray(saved.trackedTrades)
        ? saved.trackedTrades.filter(
            (t): t is TgTrackedTrade =>
              Boolean(
                t &&
                  typeof t.id === 'string' &&
                  ALLOWED_SYMBOLS.has(t.symbol) &&
                  ALLOWED_TIMEFRAMES.has(t.timeframe) &&
                  (t.direction === 'BUY' || t.direction === 'SELL') &&
                  Number.isFinite(t.entryPrice) &&
                  t.entryPrice > 0
              )
          )
        : [];

      const mergedInput = { ...def.input, ...(saved.input ?? {}) };
      if (!Number.isFinite(mergedInput.balance) || mergedInput.balance < MIN_BALANCE_USD) {
        mergedInput.balance = MIN_BALANCE_USD;
      }

      const savedSsid =
        typeof saved.pocketOptionSsid === 'string' && parsePocketSsid(saved.pocketOptionSsid)
          ? saved.pocketOptionSsid.trim()
          : def.pocketOptionSsid;
      const otcTf =
        saved.otcTimeframe && ALLOWED_TIMEFRAMES.has(saved.otcTimeframe)
          ? saved.otcTimeframe
          : def.otcTimeframe;

      tgChatStates.set(chatId, {
        input: mergedInput,
        network:
          saved.network === 'bybit' || saved.network === 'testnet' || saved.network === 'spot'
            ? saved.network
            : def.network,
        bestScope: isValidBestScope(saved.bestScope) ? saved.bestScope : def.bestScope,
        sendChartScreenshots:
          typeof saved.sendChartScreenshots === 'boolean'
            ? saved.sendChartScreenshots
            : def.sendChartScreenshots,
        awaitingInput: null,
        pocketOptionSsid: savedSsid,
        otcTimeframe: otcTf,
        trackedTrades,
        backtest: {
          symbol: btSym,
          timeframe: btTf,
          months: btMonths,
          minScore: btMin,
          indicatorPreset: btPreset,
        },
        watch: {
          enabled: Boolean(saved.watch?.enabled),
          symbol: wSym,
          timeframe: wTf,
          lastNotifiedTargetTs: Number(saved.watch?.lastNotifiedTargetTs ?? 0) || 0,
        },
        idealBroadcast: {
          enabled: Boolean(ib?.enabled),
          timeframe: ibTf,
          minScore,
          symbols: savedSyms,
          lastScanKey: 0,
          lastSentBySymbol:
            ib?.lastSentBySymbol && typeof ib.lastSentBySymbol === 'object'
              ? ib.lastSentBySymbol
              : {},
        },
      });
    }
  } catch {
    // Ignore corrupt state file
  }
}

loadTgChatStates();

function getTgChatState(chatId: string): TgUserCalcState {
  let st = tgChatStates.get(chatId);
  if (!st) {
    st = createDefaultTgState();
    tgChatStates.set(chatId, st);
  }
  return st;
}

const ROLLING_MINUTE_SPAN: Partial<Record<Timeframe, number>> = {
  '5m': 5,
  '15m': 15,
  '30m': 30,
};

const MINUTE_ALIGNED_TFS = new Set<Timeframe>(['1m', '5m', '15m', '30m']);

function buildRollingCandlesFromOneMinute(candles1m: Candle[], spanMinutes: number): Candle[] {
  const rolling: Candle[] = [];
  for (let end = candles1m.length; end - spanMinutes >= 0; end -= spanMinutes) {
    const slice = candles1m.slice(end - spanMinutes, end);
    let high = -Infinity;
    let low = Infinity;
    let vol = 0;
    for (const bar of slice) {
      if (bar.high > high) high = bar.high;
      if (bar.low < low) low = bar.low;
      vol += bar.vol;
    }
    const first = slice[0];
    const lastBar = slice[slice.length - 1];
    rolling.push({
      ts: first.ts,
      closeTime: lastBar.closeTime,
      open: first.open,
      high,
      low,
      close: lastBar.close,
      vol,
      isClosed: lastBar.isClosed,
    });
  }
  rolling.reverse();
  return rolling;
}

const closed1mMarketCache = new Map<string, number>();

async function analyzePairForOutput(
  symbol: string,
  timeframe: Timeframe,
  feed: FeedSource,
  stopLossPct = 0.02,
  takeProfitPct = 0.04
) {
  const rollingSpan = ROLLING_MINUTE_SPAN[timeframe];
  let market: MarketFetchResult | null = null;
  let analysisInput: Candle[] = [];
  let isRollingMinute = false;
  let rollingNextMinuteStart = 0;

  const closedSkipUntil = closed1mMarketCache.get(symbol) ?? 0;
  if (rollingSpan && Date.now() >= closedSkipUntil) {
    try {
      const reqLimit = rollingSpan === 5 ? 450 : rollingSpan === 15 ? 900 : 1000;
      const m1 = await fetchMarketKlines(symbol, '1m', feed, reqLimit);
      const synced1m: Candle[] = m1.candles.map((c) => ({ ...c }));
      if (synced1m.length > 0 && m1.livePrice > 0) {
        const tail = synced1m[synced1m.length - 1];
        if (!tail.isClosed) {
          tail.close = m1.livePrice;
          tail.high = Math.max(tail.high, m1.livePrice);
          tail.low = Math.min(tail.low, m1.livePrice);
        }
      }
      const last1m = synced1m[synced1m.length - 1];
      const nowMs = Date.now();
      const isLiveNow = Boolean(last1m && nowMs - last1m.closeTime < 2 * 60_000);
      if (isLiveNow && Math.floor(synced1m.length / rollingSpan) >= 32) {
        const rolled = buildRollingCandlesFromOneMinute(synced1m, rollingSpan);
        if (rolled.length >= 32) {
          market = { ...m1, candles: rolled };
          analysisInput = rolled;
          isRollingMinute = true;
          const clockNextMin = Math.floor(nowMs / 60_000) * 60_000 + 60_000;
          rollingNextMinuteStart = Math.max(clockNextMin, last1m.ts + 60_000);
        }
      } else if (!isLiveNow) {
        closed1mMarketCache.set(symbol, nowMs + 180_000);
      }
    } catch {
      // Fall back to standard exchange candles below
    }
  }

  if (!market) {
    market = await fetchMarketKlines(symbol, timeframe, feed, 150);
    // Sync live forming candle close/high/low with current ticker price so signals reflect real-time action
    analysisInput = market.candles.map((c) => ({ ...c }));
    if (analysisInput.length > 0 && market.livePrice > 0) {
      const tail = analysisInput[analysisInput.length - 1];
      if (!tail.isClosed) {
        tail.close = market.livePrice;
        tail.high = Math.max(tail.high, market.livePrice);
        tail.low = Math.min(tail.low, market.livePrice);
      }
    }
  }

  const closedCandles = analysisInput.filter((c) => c.isClosed);
  const enriched = calcIndicators(analysisInput, bot.config.indicators);
  const score = calcScore(enriched, bot.config.indicators);
  const last = enriched[enriched.length - 1];

  const indicators = {
    ema9: last?.emaFast ?? null,
    ema21: last?.emaSlow ?? null,
    rsi14: last?.rsi ?? null,
    macd: last?.macd ?? null,
    macdSig: last?.macdSig ?? null,
  };

  const activeCandle = analysisInput[analysisInput.length - 1];
  const lastClosed = closedCandles[closedCandles.length - 1] ?? activeCandle;
  const tfMs = TIMEFRAME_MS[timeframe];

  let candleTiming: CandleTiming;
  if (isRollingMinute && activeCandle) {
    candleTiming = {
      analyzedStartTs: activeCandle.ts,
      analyzedEndTs: rollingNextMinuteStart,
      analyzedClose: market.livePrice || activeCandle.close,
      analyzedIsClosed: false,
      targetStartTs: rollingNextMinuteStart,
      targetEndTs: rollingNextMinuteStart + tfMs,
      isRollingMinute: true,
    };
  } else {
    const isLiveForming = Boolean(activeCandle && !activeCandle.isClosed);
    const currentAnchor = isLiveForming ? activeCandle : lastClosed;
    const analyzedStartTs = currentAnchor?.ts ?? Date.now();
    const analyzedEndTs = analyzedStartTs + tfMs;
    const targetStartTs =
      timeframe === '1m' && isLiveForming
        ? Math.max(analyzedEndTs, Math.floor(Date.now() / 60_000) * 60_000 + 60_000)
        : analyzedEndTs;
    candleTiming = {
      analyzedStartTs,
      analyzedEndTs,
      analyzedClose: isLiveForming
        ? market.livePrice || activeCandle.close
        : lastClosed?.close ?? market.livePrice,
      analyzedIsClosed: !isLiveForming,
      targetStartTs,
      targetEndTs: targetStartTs + tfMs,
      isRollingMinute: false,
    };
  }

  const formatted = buildFormattedSignal({
    symbol,
    timeframe,
    price: market.livePrice,
    change24hPct: market.change24hPct,
    score,
    indicators,
    minScore: bot.config.minScore,
    stopLossPct,
    takeProfitPct,
    candleTiming,
    fetchedAt: market.fetchedAt,
  });

  return { market, closedCandles, enriched, score, indicators, candleTiming, formatted };
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>
): Promise<Array<PromiseSettledResult<R>>> {
  const results: Array<PromiseSettledResult<R>> = new Array(items.length);
  let nextIdx = 0;
  const worker = async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      try {
        const value = await fn(items[idx]);
        results[idx] = { status: 'fulfilled', value };
      } catch (reason) {
        results[idx] = { status: 'rejected', reason };
      }
    }
  };
  const workers = Array.from({ length: Math.min(concurrency, Math.max(1, items.length)) }, () =>
    worker()
  );
  await Promise.all(workers);
  return results;
}

async function evaluateIdealMarketSetups(
  timeframe: Timeframe,
  feed: FeedSource,
  allowedSymbols?: string[] | Set<string>,
  stopLossPct = bot.config.stopLossPct,
  takeProfitPct = bot.config.takeProfitPct
) {
  const filterSet =
    allowedSymbols instanceof Set
      ? allowedSymbols
      : Array.isArray(allowedSymbols) && allowedSymbols.length > 0
      ? new Set(allowedSymbols)
      : null;

  const targetInstruments = filterSet
    ? MARKET_INSTRUMENTS.filter((inst) => filterSet.has(inst.symbol))
    : MARKET_INSTRUMENTS;

  const scanList = targetInstruments.length > 0 ? targetInstruments : MARKET_INSTRUMENTS;

  const results = await mapWithConcurrency(scanList, 6, async (inst) => {
    const analysis = await analyzePairForOutput(
      inst.symbol,
      timeframe,
      feed,
      stopLossPct,
      takeProfitPct
    );
    const { score, indicators, market, candleTiming } = analysis;
    const direction = score.buy >= score.sell ? ('BUY' as const) : ('SELL' as const);
    const activeScore = direction === 'BUY' ? score.buy : score.sell;
    const opposingScore = direction === 'BUY' ? score.sell : score.buy;

    let qualityScore = activeScore * 10 - opposingScore * 14;
    const rsi = indicators.rsi14;
    if (rsi !== null) {
      if (direction === 'BUY') {
        if (rsi >= 35 && rsi <= 64) qualityScore += 8;
        else if (rsi > 70) qualityScore -= 15;
      } else {
        if (rsi >= 36 && rsi <= 65) qualityScore += 8;
        else if (rsi < 30) qualityScore -= 15;
      }
    }

    if (
      indicators.ema9 !== null &&
      indicators.ema21 !== null &&
      indicators.macd !== null &&
      indicators.macdSig !== null
    ) {
      const aligned =
        direction === 'BUY'
          ? indicators.ema9 > indicators.ema21 && indicators.macd > indicators.macdSig
          : indicators.ema9 < indicators.ema21 && indicators.macd < indicators.macdSig;
      if (aligned) qualityScore += 6;
    }

    const qualityLabel =
      activeScore >= 7 && opposingScore === 0
        ? 'Идеальный сигнал'
        : activeScore >= 6 && opposingScore <= 1
        ? 'Сильный сигнал'
        : activeScore >= 4
        ? 'Уверенный перевес'
        : 'Слабый перевес';

    const pick: IdealTradePick = {
      symbol: inst.symbol,
      label: inst.label,
      category: inst.category,
      timeframe,
      direction,
      buyScore: score.buy,
      sellScore: score.sell,
      activeScore,
      opposingScore,
      qualityScore,
      qualityLabel,
      price: market.livePrice,
      change24hPct: market.change24hPct,
      rsi14: indicators.rsi14,
      source: market.source,
      candleTiming,
    };

    return { pick, analysis };
  });

  const valid = results
    .filter(
      (
        r
      ): r is PromiseFulfilledResult<{
        pick: IdealTradePick;
        analysis: Awaited<ReturnType<typeof analyzePairForOutput>>;
      }> => r.status === 'fulfilled'
    )
    .map((r) => r.value);

  if (valid.length === 0) {
    throw new Error('Не удалось загрузить котировки ни по одному инструменту');
  }

  const sortPool = (
    list: Array<{
      pick: IdealTradePick;
      analysis: Awaited<ReturnType<typeof analyzePairForOutput>>;
    }>
  ) =>
    list.sort((a, b) => {
      if (b.pick.qualityScore !== a.pick.qualityScore) {
        return b.pick.qualityScore - a.pick.qualityScore;
      }
      if (b.pick.activeScore !== a.pick.activeScore) {
        return b.pick.activeScore - a.pick.activeScore;
      }
      return a.pick.opposingScore - b.pick.opposingScore;
    });

  sortPool(valid);

  const strong = valid.filter(
    (v) =>
      v.analysis.formatted.verdict !== 'NEUTRAL' &&
      v.pick.activeScore >= 4 &&
      v.pick.activeScore > v.pick.opposingScore
  );
  const pool = strong.length > 0 ? strong : valid;

  const winner = pool[0];
  const topPicks = pool.slice(0, 3).map((item) => item.pick);

  return {
    winner,
    topPicks,
    valid,
    scannedCount: valid.length,
  };
}

const OTC_BEST_SCAN_SYMBOLS = [
  'EURUSD_otc',
  'GBPUSD_otc',
  'USDJPY_otc',
  'AUDUSD_otc',
  'USDCAD_otc',
  'EURGBP_otc',
  'EURJPY_otc',
  'GBPJPY_otc',
  'XAUUSD_otc',
  'AUDCAD_otc',
];

function resolveChatPocketSsid(chatId: string): string | null {
  const st = getTgChatState(chatId);
  if (st.pocketOptionSsid && parsePocketSsid(st.pocketOptionSsid)) {
    return st.pocketOptionSsid;
  }
  const envSsid = process.env.POCKET_OPTION_SSID?.trim() || '';
  return envSsid && parsePocketSsid(envSsid) ? envSsid : null;
}

function getBinaryExpiryHint(tf: Timeframe): string {
  switch (tf) {
    case '1m':
      return '1–3 минуты (1–3 свечи)';
    case '5m':
      return '5–15 минут (1–3 свечи)';
    case '15m':
      return '15–30 минут (1–2 свечи)';
    case '30m':
      return '30–60 минут (1–2 свечи)';
    case '1h':
      return '1–2 часа (1–2 свечи)';
    case '4h':
      return '4 часа (1 свеча)';
    case '1d':
      return '1 день (1 свеча)';
  }
}

async function analyzeOtcPairForOutput(
  chatId: string,
  asset: string,
  timeframe: Timeframe,
  stopLossPct = 0.02,
  takeProfitPct = 0.04
) {
  const ssid = resolveChatPocketSsid(chatId);
  if (!ssid) {
    throw new Error('Pocket Option SSID не подключён. Нажмите «🔑 Подключить SSID».');
  }
  const po = await fetchPocketOtcCandles(ssid, asset, timeframe);
  const tfMs = TIMEFRAME_MS[timeframe];
  const nowMs = Date.now();
  const analysisInput: Candle[] = po.candles.map((c) => {
    const closeTime = c.ts + tfMs - 1;
    return {
      ...c,
      closeTime,
      isClosed: closeTime <= nowMs,
    };
  });
  const closedCandles = analysisInput.filter((c) => c.isClosed);
  const enriched = calcIndicators(analysisInput, bot.config.indicators);
  const score = calcScore(enriched, bot.config.indicators);
  const last = enriched[enriched.length - 1];
  const indicators = {
    ema9: last?.emaFast ?? null,
    ema21: last?.emaSlow ?? null,
    rsi14: last?.rsi ?? null,
    macd: last?.macd ?? null,
    macdSig: last?.macdSig ?? null,
  };

  const activeCandle = analysisInput[analysisInput.length - 1];
  const lastClosed = closedCandles[closedCandles.length - 1] ?? activeCandle;
  const isLiveForming = Boolean(activeCandle && !activeCandle.isClosed);
  const currentAnchor = isLiveForming ? activeCandle : lastClosed;
  const analyzedStartTs = currentAnchor?.ts ?? nowMs;
  const analyzedEndTs = analyzedStartTs + tfMs;
  const targetStartTs =
    timeframe === '1m' && isLiveForming
      ? Math.max(analyzedEndTs, Math.floor(nowMs / 60_000) * 60_000 + 60_000)
      : analyzedEndTs;

  const candleTiming: CandleTiming = {
    analyzedStartTs,
    analyzedEndTs,
    analyzedClose: isLiveForming
      ? po.livePrice || activeCandle.close
      : lastClosed?.close ?? po.livePrice,
    analyzedIsClosed: !isLiveForming,
    targetStartTs,
    targetEndTs: targetStartTs + tfMs,
    isRollingMinute: false,
  };

  const fetchedAt = formatTimestamp();
  const formatted = buildFormattedSignal({
    symbol: asset,
    timeframe,
    price: po.livePrice,
    change24hPct: po.change24hPct,
    score,
    indicators,
    minScore: bot.config.minScore,
    stopLossPct,
    takeProfitPct,
    candleTiming,
    fetchedAt,
  });

  return {
    po,
    market: {
      candles: analysisInput,
      livePrice: po.livePrice,
      change24hPct: po.change24hPct,
      source: 'pocket-option' as MarketDataOrigin,
      fetchedAt,
    },
    closedCandles,
    enriched,
    score,
    indicators,
    candleTiming,
    formatted,
  };
}

async function evaluateBestOtcSetups(chatId: string, timeframe: Timeframe) {
  const ssid = resolveChatPocketSsid(chatId);
  if (!ssid) {
    throw new Error('Pocket Option SSID не подключён. Нажмите «🔑 Подключить SSID».');
  }
  const st = getTgChatState(chatId);
  const slPct = st.input.stopLossPct / 100;
  const tpPct = st.input.takeProfitPct / 100;

  // Serialize requests cleanly through the single pooled Pocket Option WS
  const results = await mapWithConcurrency(OTC_BEST_SCAN_SYMBOLS, 1, async (asset) => {
    const analysis = await analyzeOtcPairForOutput(chatId, asset, timeframe, slPct, tpPct);
    const { score, indicators, formatted } = analysis;
    const direction = score.buy >= score.sell ? ('BUY' as const) : ('SELL' as const);
    const activeScore = direction === 'BUY' ? score.buy : score.sell;
    const opposingScore = direction === 'BUY' ? score.sell : score.buy;
    let qualityScore = activeScore * 10 - opposingScore * 14;
    const rsi = indicators.rsi14;
    if (rsi !== null) {
      if (direction === 'BUY') {
        if (rsi >= 35 && rsi <= 64) qualityScore += 8;
        else if (rsi > 72) qualityScore -= 16;
      } else {
        if (rsi >= 36 && rsi <= 65) qualityScore += 8;
        else if (rsi < 28) qualityScore -= 16;
      }
    }
    if (
      indicators.ema9 !== null &&
      indicators.ema21 !== null &&
      ((direction === 'BUY' && indicators.ema9 > indicators.ema21) ||
        (direction === 'SELL' && indicators.ema9 < indicators.ema21))
    ) {
      qualityScore += 6;
    }
    if (formatted.verdict !== 'NEUTRAL') qualityScore += 10;

    return {
      asset,
      direction,
      activeScore,
      opposingScore,
      qualityScore,
      analysis,
    };
  });

  const valid: Array<{
    asset: string;
    direction: 'BUY' | 'SELL';
    activeScore: number;
    opposingScore: number;
    qualityScore: number;
    analysis: Awaited<ReturnType<typeof analyzeOtcPairForOutput>>;
  }> = [];
  let firstErr = '';

  for (const r of results) {
    if (r.status === 'fulfilled') {
      valid.push(r.value);
    } else if (!firstErr) {
      firstErr = r.reason instanceof Error ? r.reason.message : String(r.reason);
    }
  }

  if (valid.length === 0) {
    throw new Error(firstErr || 'Не удалось получить OTC-котировки с Pocket Option');
  }

  valid.sort((a, b) => {
    if (b.qualityScore !== a.qualityScore) return b.qualityScore - a.qualityScore;
    if (b.activeScore !== a.activeScore) return b.activeScore - a.activeScore;
    return a.opposingScore - b.opposingScore;
  });

  const strong = valid.filter(
    (v) => v.analysis.formatted.verdict !== 'NEUTRAL' && v.activeScore >= 4
  );
  const pool = strong.length > 0 ? strong : valid;

  return {
    winner: pool[0],
    topPicks: pool.slice(0, 3),
    scannedCount: valid.length,
  };
}

const tgHttpsAgent = new https.Agent({
  keepAlive: true,
  maxSockets: 8,
});

async function tgApiCall<T = unknown>(
  token: string,
  method: string,
  payload?: Record<string, unknown>,
  timeoutMs = 10_000,
  externalSignal?: AbortSignal
): Promise<{
  ok: boolean;
  error_code?: number;
  result?: T;
  description?: string;
  parameters?: { retry_after?: number };
}> {
  const bodyStr = JSON.stringify(payload ?? {});
  const bodyLen = Buffer.byteLength(bodyStr, 'utf8');

  return new Promise((resolve, reject) => {
    if (externalSignal?.aborted) {
      const abortErr = new Error('Aborted');
      abortErr.name = 'AbortError';
      reject(abortErr);
      return;
    }

    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onAbort);
      }
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const req = https.request(
      {
        hostname: 'api.telegram.org',
        port: 443,
        path: `/bot${token}/${method}`,
        method: 'POST',
        family: 4,
        agent: tgHttpsAgent,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': bodyLen,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          if (settled) return;
          settled = true;
          cleanup();
          const rawText = Buffer.concat(chunks).toString('utf8');
          try {
            resolve(
              JSON.parse(rawText) as {
                ok: boolean;
                error_code?: number;
                result?: T;
                description?: string;
                parameters?: { retry_after?: number };
              }
            );
          } catch {
            resolve({
              ok: false,
              error_code: res.statusCode || 502,
              description: rawText.slice(0, 180) || `HTTP ${res.statusCode}`,
            });
          }
        });
        res.on('error', (err) => fail(err));
      }
    );

    const onAbort = () => {
      const abortErr = new Error('Telegram API request aborted');
      abortErr.name = 'AbortError';
      req.destroy(abortErr);
      fail(abortErr);
    };

    if (externalSignal) {
      externalSignal.addEventListener('abort', onAbort, { once: true });
    }

    timer = setTimeout(() => {
      const timeoutErr = new Error(`Telegram API timeout (${method})`);
      timeoutErr.name = 'AbortError';
      req.destroy(timeoutErr);
      fail(timeoutErr);
    }, timeoutMs);

    req.on('error', (err) => fail(err));
    req.write(bodyStr);
    req.end();
  });
}

async function tgSendPhoto(
  token: string,
  chatId: string | number,
  pngBuffer: Buffer,
  caption: string,
  reply_markup?: Record<string, unknown>,
  timeoutMs = 15_000
): Promise<{ ok: boolean; error_code?: number; description?: string }> {
  const boundary = `----SoberTradeChart${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
  const safeCaption = caption.slice(0, 1000);
  const parts: Buffer[] = [];

  const appendField = (name: string, value: string) => {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
        'utf8'
      )
    );
  };

  appendField('chat_id', String(chatId));
  appendField('parse_mode', 'HTML');
  appendField('caption', safeCaption);
  if (reply_markup) {
    appendField('reply_markup', JSON.stringify(reply_markup));
  }
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="photo"; filename="chart.png"\r\nContent-Type: image/png\r\n\r\n`,
      'utf8'
    )
  );
  parts.push(pngBuffer);
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'));
  const body = Buffer.concat(parts);

  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const done = (res: { ok: boolean; error_code?: number; description?: string }) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(res);
    };

    const req = https.request(
      {
        hostname: 'api.telegram.org',
        port: 443,
        path: `/bot${token}/sendPhoto`,
        method: 'POST',
        family: 4,
        agent: tgHttpsAgent,
        headers: {
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
          'Content-Length': body.length,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          try {
            done(JSON.parse(raw) as { ok: boolean; error_code?: number; description?: string });
          } catch {
            done({ ok: false, error_code: res.statusCode || 502, description: raw.slice(0, 160) });
          }
        });
        res.on('error', (err) => done({ ok: false, description: err.message }));
      }
    );

    timer = setTimeout(() => {
      req.destroy();
      done({ ok: false, description: 'sendPhoto timeout' });
    }, timeoutMs);

    req.on('error', (err) => done({ ok: false, description: err.message }));
    req.write(body);
    req.end();
  });
}

function escapeTgHtml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function buildAnalysisInlineKeyboard(
  symbol: string,
  activeTf: Timeframe,
  isWatchActive = false,
  openTrade?: TgTrackedTrade
) {
  const row1: Timeframe[] = ['1m', '5m', '15m', '30m'];
  const row2: Timeframe[] = ['1h', '4h', '1d'];
  return {
    inline_keyboard: [
      row1.map((tf) => ({
        text: tf === activeTf ? `[${tf}]` : tf,
        callback_data: `ana:${symbol}:${tf}`,
      })),
      [
        ...row2.map((tf) => ({
          text: tf === activeTf ? `[${tf}]` : tf,
          callback_data: `ana:${symbol}:${tf}`,
        })),
        { text: '🔄', callback_data: `ana:${symbol}:${activeTf}` },
      ],
      openTrade
        ? [
            { text: '📸 График EMA/RSI', callback_data: `chart:${symbol}:${activeTf}` },
            { text: `🔒 Выйти (${openTrade.direction})`, callback_data: `tclose:${openTrade.id}` },
          ]
        : [
            { text: '🟢 Вход ↑', callback_data: `topen:${symbol}:${activeTf}:BUY` },
            { text: '🔴 Вход ↓', callback_data: `topen:${symbol}:${activeTf}:SELL` },
            { text: '📸 График', callback_data: `chart:${symbol}:${activeTf}` },
          ],
      [
        isWatchActive
          ? { text: '🔕 Стоп автосигнал', callback_data: 'watch:off' }
          : { text: `🔔 Заранее (${activeTf})`, callback_data: `watch:on:${symbol}:${activeTf}` },
        { text: '🧪 Тест 3–6м', callback_data: `bt:sym:${symbol}` },
      ],
      [
        { text: '🎯 Лучшая', callback_data: 'menu:best' },
        { text: '📂 Категории', callback_data: 'menu:pairs' },
        { text: '🧮 Баланс', callback_data: 'menu:calc' },
      ],
    ],
  };
}

function resolveScopeSymbols(st: TgUserCalcState, scopeOverride?: BestPickScope): string[] {
  const scope = scopeOverride ?? st.bestScope ?? 'all';
  if (scope === 'all') return ALL_MARKET_SYMBOLS;
  if (scope === 'custom') {
    return st.idealBroadcast.symbols.length > 0 ? st.idealBroadcast.symbols : ALL_MARKET_SYMBOLS;
  }
  return getInstrumentsByCategory(scope).map((i) => i.symbol);
}

function formatScopeLabel(scope: BestPickScope, customCount: number): string {
  switch (scope) {
    case 'crypto':
      return `🪙 Криптовалюты (${getInstrumentsByCategory('crypto').length})`;
    case 'fx':
      return `💱 Валютные пары (${getInstrumentsByCategory('fx').length})`;
    case 'commodities':
      return `🛢️ Металлы и сырьё (${getInstrumentsByCategory('commodities').length})`;
    case 'stocks':
      return `📈 Акции и ETF (${getInstrumentsByCategory('stocks').length})`;
    case 'custom':
      return customCount > 0
        ? `⚙️ Вручную выбранные (${customCount})`
        : `🌐 Все (ручной список пуст → все ${ALL_MARKET_SYMBOLS.length})`;
    default:
      return `🌐 Все категории (${ALL_MARKET_SYMBOLS.length})`;
  }
}

function formatNetworkLabel(net: FeedSource): string {
  if (net === 'bybit') return 'Bybit';
  if (net === 'testnet') return 'Binance Testnet';
  return 'Binance Spot';
}

function buildMainMenuKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: '🎯 Автовыбор лучшей сделки', callback_data: 'menu:best' },
      ],
      [
        { text: '⚡ OTC Трейдинг (Pocket Option)', callback_data: 'menu:otc' },
      ],
      [
        { text: '📡 Рассылка идеальных', callback_data: 'menu:ideal' },
        { text: '⚙️ Выбрать пары', callback_data: 'idl:pairs' },
      ],
      [
        { text: '🪙 Крипта', callback_data: 'cat:crypto' },
        { text: '💱 Валюты', callback_data: 'cat:fx' },
      ],
      [
        { text: '🛢️ Сырьё и металлы', callback_data: 'cat:commodities' },
        { text: '📈 Акции и ETF', callback_data: 'cat:stocks' },
      ],
      [
        { text: 'BTC · 1m', callback_data: 'ana:BTC/USDT:1m' },
        { text: 'XAU · 15m', callback_data: 'ana:XAU/USD:15m' },
        { text: 'EUR/USD · 15m', callback_data: 'ana:EUR/USD:15m' },
      ],
      [
        { text: '🧮 Калькулятор ($10+)', callback_data: 'menu:calc' },
        { text: '🧪 Тест 3–6 мес', callback_data: 'menu:bt' },
      ],
      [
        { text: '📊 Активные сделки', callback_data: 'menu:trades' },
        { text: '⚙️ Настройки', callback_data: 'menu:settings' },
      ],
    ],
  };
}

function buildSettingsView(chatId: string) {
  const st = getTgChatState(chatId);
  const ib = st.idealBroadcast;
  const scope = st.bestScope ?? 'all';
  const customCount = ib.symbols.length;

  const nCrypto = getInstrumentsByCategory('crypto').length;
  const nFx = getInstrumentsByCategory('fx').length;
  const nComm = getInstrumentsByCategory('commodities').length;
  const nStocks = getInstrumentsByCategory('stocks').length;

  const markScope = (target: BestPickScope, label: string) =>
    scope === target ? `[${label}]` : label;

  const text =
    `<b>⚙️ Настройки Sober Trade</b>\n\n` +
    `🎯 <b>Категория автовыбора:</b> ${escapeTgHtml(formatScopeLabel(scope, customCount))}\n` +
    `⏱️ <b>Таймфрейм по умолчанию:</b> ${escapeTgHtml(ib.timeframe)}\n` +
    `📡 <b>Фильтр силы сигнала:</b> от ${ib.minScore}/9\n` +
    `📸 <b>Скриншоты EMA/RSI на сигналах:</b> ${st.sendChartScreenshots ? '🟢 Включены' : '⚪ Выключены'}\n` +
    `🏦 <b>Источник крипто-котировок:</b> ${escapeTgHtml(formatNetworkLabel(st.network))}\n` +
    `📋 <b>Ручной список пар:</b> ${customCount} из ${ALL_MARKET_SYMBOLS.length}\n\n` +
    `<i>Выберите категорию ниже — «🎯 Автовыбор лучшей сделки» будет искать только в ней (или по всем сразу):</i>`;

  const rowTf1: Timeframe[] = ['1m', '5m', '15m', '30m'];
  const rowTf2: Timeframe[] = ['1h', '4h', '1d'];

  const reply_markup = {
    inline_keyboard: [
      [
        { text: markScope('all', `🌐 Все (${ALL_MARKET_SYMBOLS.length})`), callback_data: 'set:scope:all' },
        { text: markScope('custom', `⚙️ Свои (${customCount})`), callback_data: 'set:scope:custom' },
      ],
      [
        { text: markScope('crypto', `🪙 Крипта (${nCrypto})`), callback_data: 'set:scope:crypto' },
        { text: markScope('fx', `💱 Валюты (${nFx})`), callback_data: 'set:scope:fx' },
      ],
      [
        { text: markScope('commodities', `🛢️ Сырьё (${nComm})`), callback_data: 'set:scope:commodities' },
        { text: markScope('stocks', `📈 Акции (${nStocks})`), callback_data: 'set:scope:stocks' },
      ],
      rowTf1.map((tf) => ({
        text: tf === ib.timeframe ? `[${tf}]` : tf,
        callback_data: `set:tf:${tf}`,
      })),
      rowTf2.map((tf) => ({
        text: tf === ib.timeframe ? `[${tf}]` : tf,
        callback_data: `set:tf:${tf}`,
      })),
      [
        { text: st.network === 'spot' ? '[Binance Spot]' : 'Binance Spot', callback_data: 'set:net:spot' },
        { text: st.network === 'bybit' ? '[Bybit]' : 'Bybit', callback_data: 'set:net:bybit' },
        { text: st.network === 'testnet' ? '[Testnet]' : 'Testnet', callback_data: 'set:net:testnet' },
      ],
      [4, 5, 6].map((lvl) => ({
        text: lvl === ib.minScore ? `[Сила ${lvl}+/9]` : `Сила ${lvl}+/9`,
        callback_data: `set:min:${lvl}`,
      })),
      [
        {
          text: st.sendChartScreenshots ? '📸 Скрины EMA/RSI: 🟢 Вкл' : '📸 Скрины EMA/RSI: ⚪ Выкл',
          callback_data: 'set:chart:tog',
        },
        { text: '🧪 Тест 3–6 мес', callback_data: 'menu:bt' },
      ],
      [
        { text: '🎯 Автовыбор сейчас', callback_data: 'menu:best' },
        { text: '⚡ OTC (Pocket Option)', callback_data: 'menu:otc' },
      ],
      [
        { text: '⚙️ Выбрать пары', callback_data: 'idl:pairs' },
        { text: '📡 Рассылка', callback_data: 'menu:ideal' },
      ],
      [
        { text: '🧮 Калькулятор', callback_data: 'menu:calc' },
        { text: '⬅️ Меню', callback_data: 'menu:home' },
      ],
    ],
  };

  return { text, reply_markup };
}

function buildIdealBroadcastView(chatId: string) {
  const st = getTgChatState(chatId);
  const ib = st.idealBroadcast;
  const selectedCount = ib.symbols.length;
  const totalCount = MARKET_INSTRUMENTS.length;
  const statusText = ib.enabled ? '🟢 <b>Включена</b>' : '⚪ <b>Выключена</b>';
  const thresholdLabel =
    ib.minScore >= 6
      ? '6+/9 (Только идеальные)'
      : ib.minScore === 5
      ? '5+/9 (Сильные и идеальные)'
      : '4+/9 (Все уверенные)';

  const previewList =
    selectedCount === 0
      ? '<i>Не выбрано ни одной пары</i>'
      : selectedCount === totalCount
      ? `<i>Все доступные инструменты (${totalCount} шт.)</i>`
      : escapeTgHtml(
          ib.symbols.slice(0, 10).join(', ') +
            (selectedCount > 10 ? ` и ещё ${selectedCount - 10}` : '')
        );

  const cadenceNote = MINUTE_ALIGNED_TFS.has(ib.timeframe)
    ? 'Проверка ~за 15 сек до ближайшей минуты входа. Повтор по одной и той же паре в ту же сторону ставится на паузу (без спама).'
    : 'Проверка каждые 5 минут по выбранным активам, без повторного спама.';

  const text =
    `<b>📡 Рассылка идеальных сделок</b>\n\n` +
    `📌 <b>Статус:</b> ${statusText}\n` +
    `⏱️ <b>Таймфрейм:</b> ${escapeTgHtml(ib.timeframe)}\n` +
    `🎯 <b>Фильтр силы:</b> ${escapeTgHtml(thresholdLabel)}\n` +
    `📊 <b>Выбрано пар:</b> ${selectedCount} из ${totalCount}\n` +
    `${previewList}\n\n` +
    `<i>${escapeTgHtml(cadenceNote)}</i>`;

  const rowTf1: Timeframe[] = ['1m', '5m', '15m', '30m'];
  const rowTf2: Timeframe[] = ['1h', '4h', '1d'];

  const reply_markup = {
    inline_keyboard: [
      [
        ib.enabled
          ? { text: '🔕 Выключить рассылку', callback_data: 'idl:tog' }
          : { text: '🔔 Включить рассылку', callback_data: 'idl:tog' },
        { text: '⚡ Проверить сейчас', callback_data: 'idl:now' },
      ],
      rowTf1.map((tf) => ({
        text: tf === ib.timeframe ? `[${tf}]` : tf,
        callback_data: `idl:tf:${tf}`,
      })),
      rowTf2.map((tf) => ({
        text: tf === ib.timeframe ? `[${tf}]` : tf,
        callback_data: `idl:tf:${tf}`,
      })),
      [4, 5, 6].map((lvl) => ({
        text: lvl === ib.minScore ? `[От ${lvl}/9]` : `От ${lvl}/9`,
        callback_data: `idl:min:${lvl}`,
      })),
      [
        { text: `⚙️ Выбрать пары (${selectedCount}/${totalCount})`, callback_data: 'idl:pairs' },
        { text: '⬅️ Меню', callback_data: 'menu:home' },
      ],
    ],
  };

  return { text, reply_markup };
}

function buildIdealPairsOverviewView(chatId: string) {
  const st = getTgChatState(chatId);
  const selectedSet = new Set(st.idealBroadcast.symbols);

  const countCat = (cat: MarketCategory) => {
    const items = getInstrumentsByCategory(cat);
    const active = items.filter((i) => selectedSet.has(i.symbol)).length;
    return { active, total: items.length };
  };

  const cCrypto = countCat('crypto');
  const cFx = countCat('fx');
  const cComm = countCat('commodities');
  const cStocks = countCat('stocks');
  const totalSelected = selectedSet.size;
  const totalAll = MARKET_INSTRUMENTS.length;

  const text =
    `<b>⚙️ Выбор пар для рассылки и поиска</b>\n\n` +
    `Отметьте нужные инструменты по категориям (сейчас выбрано: <b>${totalSelected} из ${totalAll}</b>):\n\n` +
    `🪙 Криптовалюта: <b>${cCrypto.active}/${cCrypto.total}</b>\n` +
    `💱 Валютные пары: <b>${cFx.active}/${cFx.total}</b>\n` +
    `🛢️ Металлы и сырьё: <b>${cComm.active}/${cComm.total}</b>\n` +
    `📈 Акции и ETF: <b>${cStocks.active}/${cStocks.total}</b>`;

  const reply_markup = {
    inline_keyboard: [
      [
        { text: `🪙 Крипта (${cCrypto.active}/${cCrypto.total})`, callback_data: 'idl:cat:crypto' },
        { text: `💱 Валюты (${cFx.active}/${cFx.total})`, callback_data: 'idl:cat:fx' },
      ],
      [
        {
          text: `🛢️ Сырьё (${cComm.active}/${cComm.total})`,
          callback_data: 'idl:cat:commodities',
        },
        { text: `📈 Акции (${cStocks.active}/${cStocks.total})`, callback_data: 'idl:cat:stocks' },
      ],
      [
        { text: `✅ Выбрать все (${totalAll})`, callback_data: 'idl:all' },
        { text: '🧹 Снять все', callback_data: 'idl:clear' },
      ],
      [
        { text: '📡 К рассылке', callback_data: 'menu:ideal' },
        { text: '🎯 Искать сейчас', callback_data: 'idl:now' },
      ],
    ],
  };

  return { text, reply_markup };
}

function buildIdealCategoryPairsView(chatId: string, cat: MarketCategory) {
  const st = getTgChatState(chatId);
  const selectedSet = new Set(st.idealBroadcast.symbols);
  const items = getInstrumentsByCategory(cat);
  const activeCount = items.filter((i) => selectedSet.has(i.symbol)).length;

  const catTitle =
    cat === 'crypto'
      ? '🪙 Криптовалюты'
      : cat === 'fx'
      ? '💱 Валютные пары'
      : cat === 'commodities'
      ? '🛢️ Металлы и сырьё'
      : '📈 Акции и ETF';

  const text =
    `<b>${catTitle}</b> (выбрано ${activeCount} из ${items.length})\n\n` +
    `Нажимайте на пары, чтобы включить (✅) или убрать (⬜) их из рассылки:`;

  const cols = cat === 'commodities' ? 2 : 2;
  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  for (let i = 0; i < items.length; i += cols) {
    rows.push(
      items.slice(i, i + cols).map((item) => {
        const globalIdx = MARKET_INSTRUMENTS.findIndex((m) => m.symbol === item.symbol);
        const isSelected = selectedSet.has(item.symbol);
        const mark = isSelected ? '✅' : '⬜';
        const label =
          item.category === 'commodities'
            ? item.label
            : item.category === 'stocks'
            ? `${item.symbol} (${item.label})`
            : item.symbol;
        return {
          text: `${mark} ${label}`,
          callback_data: `idl:p:${globalIdx}`,
        };
      })
    );
  }

  rows.push([
    { text: '✅ Вся категория', callback_data: `idl:caton:${cat}` },
    { text: '🧹 Снять категорию', callback_data: `idl:catoff:${cat}` },
  ]);
  rows.push([
    { text: '⬅️ Все категории', callback_data: 'idl:pairs' },
    { text: '📡 К рассылке', callback_data: 'menu:ideal' },
  ]);

  return { text, reply_markup: { inline_keyboard: rows } };
}

function buildPairsKeyboard() {
  const nCrypto = getInstrumentsByCategory('crypto').length;
  const nFx = getInstrumentsByCategory('fx').length;
  const nComm = getInstrumentsByCategory('commodities').length;
  const nStocks = getInstrumentsByCategory('stocks').length;
  const nOtc = POCKET_OTC_INSTRUMENTS.length;
  return {
    inline_keyboard: [
      [
        { text: `🪙 Криптовалюта (${nCrypto})`, callback_data: 'cat:crypto' },
        { text: `💱 Валютные пары (${nFx})`, callback_data: 'cat:fx' },
      ],
      [
        { text: `🛢️ Металлы и сырьё (${nComm})`, callback_data: 'cat:commodities' },
        { text: `📈 Акции и ETF (${nStocks})`, callback_data: 'cat:stocks' },
      ],
      [{ text: `⚡ OTC Трейдинг Pocket Option (${nOtc})`, callback_data: 'menu:otc' }],
      [{ text: '⬅️ Главное меню', callback_data: 'menu:home' }],
    ],
  };
}

function buildCategoryKeyboard(category: MarketCategory) {
  const items = getInstrumentsByCategory(category);
  const cols = category === 'crypto' ? 3 : 2;
  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  for (let i = 0; i < items.length; i += cols) {
    rows.push(
      items.slice(i, i + cols).map((item) => ({
        text:
          item.category === 'commodities'
            ? item.label
            : item.category === 'stocks'
            ? `${item.symbol} (${item.label})`
            : item.symbol,
        callback_data: `pair:${item.symbol}`,
      }))
    );
  }
  rows.push([
    { text: '📂 Все категории', callback_data: 'menu:pairs' },
    { text: '⬅️ Меню', callback_data: 'menu:home' },
  ]);
  return { inline_keyboard: rows };
}

function buildTimeframesKeyboard(symbol: string) {
  const row1 = TG_TIMEFRAMES.slice(0, 4).map((tf) => ({
    text: tf,
    callback_data: `ana:${symbol}:${tf}`,
  }));
  const row2 = TG_TIMEFRAMES.slice(4).map((tf) => ({
    text: tf,
    callback_data: `ana:${symbol}:${tf}`,
  }));
  const cat = getInstrument(symbol)?.category ?? 'crypto';
  return {
    inline_keyboard: [
      row1,
      row2,
      [
        { text: '💱 Другой актив', callback_data: `cat:${cat}` },
        { text: '🧮 Калькулятор', callback_data: 'menu:calc' },
      ],
    ],
  };
}

function buildCalcReply(chatId: string) {
  const st = getTgChatState(chatId);
  if (st.input.balance < MIN_BALANCE_USD) {
    st.input.balance = MIN_BALANCE_USD;
  }
  const alloc = calculateBalanceAllocation(st.input, 0);
  const reservePct = 100 - st.input.workingSharePct;
  const binaryProfit80 = alloc.effectiveEntryUsdt * 0.8;

  const text =
    `<b>🧮 Sober Trade · Калькулятор баланса (от $${MIN_BALANCE_USD})</b>\n\n` +
    `💼 <b>Общий баланс:</b> $${st.input.balance.toFixed(2)}\n` +
    `⚡ <b>В работу (${st.input.workingSharePct}%):</b> $${alloc.workingCapital.toFixed(2)}\n` +
    `🛡️ <b>Резерв (${reservePct}%):</b> $${alloc.reserveCapital.toFixed(2)}\n\n` +
    `📦 <b>Слотов (макс. сделок одновременно):</b> ${st.input.maxTrades} (по $${alloc.slotBudget.toFixed(2)})\n` +
    `💵 <b>Рекомендуемый вход в 1 сделку:</b> $${alloc.effectiveEntryUsdt.toFixed(2)} (${alloc.entryPctOfTotal.toFixed(1)}% банка)\n` +
    `🛑 <b>Риск по SL (${st.input.stopLossPct}%):</b> -$${alloc.riskUsdt.toFixed(2)}\n` +
    `📈 <b>Потенц. прибыль по TP (${st.input.takeProfitPct}%):</b> +$${alloc.potentialProfitUsdt.toFixed(2)} (R:R 1:${alloc.rrRatio.toFixed(2)})\n` +
    `⏱️ <b>При выплате ~80% (экспирация):</b> +$${binaryProfit80.toFixed(2)}\n\n` +
    `<i>Нажмите «✏️ Ввести свою сумму» или напишите /calc 250 60 3 2 2 4 (минимум $${MIN_BALANCE_USD}).</i>`;

  const balMark = (b: number) => (Math.abs(st.input.balance - b) < 0.01 ? `[$${b}]` : `$${b}`);
  const slotMark = (n: number) => (st.input.maxTrades === n ? `[${n} сл.]` : `${n} сл.`);
  const riskMark = (r: number) => (Math.abs(st.input.riskPct - r) < 0.05 ? `[Риск ${r}%]` : `${r}%`);

  const reply_markup = {
    inline_keyboard: [
      [
        { text: balMark(10), callback_data: 'calc_bal:10' },
        { text: balMark(25), callback_data: 'calc_bal:25' },
        { text: balMark(50), callback_data: 'calc_bal:50' },
        { text: balMark(100), callback_data: 'calc_bal:100' },
      ],
      [
        { text: balMark(500), callback_data: 'calc_bal:500' },
        { text: balMark(1000), callback_data: 'calc_bal:1000' },
        { text: '✏️ Ввести свою сумму', callback_data: 'calc_custom' },
      ],
      [
        { text: st.input.workingSharePct === 40 ? '[40/60]' : '40/60', callback_data: 'calc_share:40' },
        { text: st.input.workingSharePct === 60 ? '[60/40]' : '60/40', callback_data: 'calc_share:60' },
        { text: st.input.workingSharePct === 80 ? '[80/20]' : '80/20', callback_data: 'calc_share:80' },
      ],
      [1, 2, 3, 5].map((s) => ({
        text: slotMark(s),
        callback_data: `calc_slots:${s}`,
      })),
      [1, 2, 3, 5].map((r) => ({
        text: riskMark(r),
        callback_data: `calc_risk:${r}`,
      })),
      [
        { text: '🧪 Проверить в истории', callback_data: 'menu:bt' },
        { text: '⬅️ Меню', callback_data: 'menu:home' },
      ],
    ],
  };

  return { text, reply_markup };
}

function buildTrackedTradesView(chatId: string) {
  const st = getTgChatState(chatId);
  const list = st.trackedTrades;
  if (list.length === 0) {
    return {
      text:
        `<b>📊 Активные отслеживаемые сделки</b>\n\n` +
        `Сейчас нет открытых сделок в трекинге.\n` +
        `Откройте любую пару (или запустите автовыбор) и нажмите <b>«🟢 Вход ↑»</b> или <b>«🔴 Вход ↓»</b> — бот пришлёт скриншот графика с EMA/RSI при входе и автоматически отправит скриншот при достижении TP/SL.`,
      reply_markup: {
        inline_keyboard: [
          [
            { text: '🎯 Автовыбор лучшей', callback_data: 'menu:best' },
            { text: '📂 Категории', callback_data: 'menu:pairs' },
          ],
          [{ text: '⬅️ Главное меню', callback_data: 'menu:home' }],
        ],
      },
    };
  }

  const lines = list.map((t, idx) => {
    const dirIcon = t.direction === 'BUY' ? '🟢 ВВЕРХ' : '🔴 ВНИЗ';
    return (
      `${idx + 1}. <b>${escapeTgHtml(t.symbol)}</b> (${escapeTgHtml(t.timeframe)}) · ${dirIcon}\n` +
      `   Вход: <code>${t.entryPrice.toFixed(4)}</code> ($${t.entryUsd.toFixed(2)}) · TP <code>${t.tpPrice.toFixed(4)}</code> · SL <code>${t.slPrice.toFixed(4)}</code>`
    );
  });

  const rows: Array<Array<{ text: string; callback_data: string }>> = list.map((t) => [
    { text: `📸 ${t.symbol}`, callback_data: `chart:${t.symbol}:${t.timeframe}` },
    { text: `🔒 Закрыть ${t.symbol}`, callback_data: `tclose:${t.id}` },
  ]);
  rows.push([
    { text: '🎯 Автовыбор', callback_data: 'menu:best' },
    { text: '⬅️ Меню', callback_data: 'menu:home' },
  ]);

  return {
    text:
      `<b>📊 Активные отслеживаемые сделки (${list.length})</b>\n\n` +
      lines.join('\n\n') +
      `\n\n<i>При достижении TP или SL бот автоматически закроет сделку и пришлёт скриншот выхода.</i>`,
    reply_markup: { inline_keyboard: rows },
  };
}

function buildBacktestKeyboard(st: TgUserCalcState) {
  const bt = st.backtest;
  const sl = st.input.stopLossPct;
  const tp = st.input.takeProfitPct;
  const btTfs: Timeframe[] = ['15m', '30m', '1h', '4h', '1d'];
  const quickSyms = ['BTC/USDT', 'ETH/USDT', 'XAU/USD', 'EUR/USD', 'NVDA'];

  return {
    inline_keyboard: [
      [
        { text: bt.months === 3 ? '[📅 3 месяца]' : '📅 3 месяца', callback_data: 'bt:m:3' },
        { text: bt.months === 6 ? '[📅 6 месяцев]' : '📅 6 месяцев', callback_data: 'bt:m:6' },
      ],
      btTfs.map((tf) => ({
        text: tf === bt.timeframe ? `[${tf}]` : tf,
        callback_data: `bt:tf:${tf}`,
      })),
      [4, 5, 6].map((lvl) => ({
        text: lvl === bt.minScore ? `[От ${lvl}/9]` : `От ${lvl}/9`,
        callback_data: `bt:min:${lvl}`,
      })),
      (['std', 'fast', 'slow'] as BacktestIndicatorPresetId[]).map((pid) => ({
        text:
          pid === bt.indicatorPreset
            ? `[${BACKTEST_INDICATOR_PRESETS[pid].shortLabel}]`
            : BACKTEST_INDICATOR_PRESETS[pid].shortLabel,
        callback_data: `bt:ind:${pid}`,
      })),
      [
        { text: sl === 1 && tp === 2 ? '[SL1/TP2%]' : '1/2%', callback_data: 'bt:rr:1:2' },
        { text: sl === 2 && tp === 4 ? '[SL2/TP4%]' : '2/4%', callback_data: 'bt:rr:2:4' },
        { text: sl === 2 && tp === 6 ? '[SL2/TP6%]' : '2/6%', callback_data: 'bt:rr:2:6' },
        { text: sl === 3 && tp === 5 ? '[SL3/TP5%]' : '3/5%', callback_data: 'bt:rr:3:5' },
      ],
      quickSyms.map((sym) => ({
        text: sym === bt.symbol ? `[${sym.split('/')[0]}]` : sym.split('/')[0],
        callback_data: `bt:sym:${sym}`,
      })),
      [
        { text: '⚡ Сравнить 6 пресетов', callback_data: 'bt:cmp' },
        { text: '📸 График доходности', callback_data: 'bt:pic' },
      ],
      [
        { text: '🧮 Калькулятор', callback_data: 'menu:calc' },
        { text: '⬅️ Меню', callback_data: 'menu:home' },
      ],
    ],
  };
}

function buildOtcMenuView(
  chatId: string,
  accountOverride?: { region?: string; balance?: number | null; isDemo?: boolean; payoutsCount?: number }
) {
  const st = getTgChatState(chatId);
  const ssid = resolveChatPocketSsid(chatId);
  const nFx = getPocketOtcByCategory('otc_fx').length;
  const nOther = getPocketOtcByCategory('otc_other').length;
  const otcTf = st.otcTimeframe ?? '1m';

  if (!ssid) {
    const text =
      `<b>⚡ OTC Трейдинг · Pocket Option</b>\n\n` +
      `📌 <b>Статус:</b> ⚪ Не подключено\n\n` +
      `Чтобы бот открывал реальные OTC-графики (<code>EUR/USD OTC</code>, <code>GBP/USD OTC</code> и др.) напрямую с серверов Pocket Option, подключите ваш <b>SSID</b> (токен сессии):\n\n` +
      `1. Откройте Pocket Option в браузере (Chrome/Edge) и войдите в аккаунт (Демо или Реал).\n` +
      `2. Нажмите <b>F12</b> → вкладка <b>Network</b> → фильтр <b>WS</b>.\n` +
      `3. Обновите страницу (F5), откройте WebSocket-соединение → вкладка <b>Messages</b>.\n` +
      `4. Найдите строку вида <code>42["auth",{"session":...}]</code> и скопируйте её целиком.\n` +
      `5. Нажмите <b>«🔑 Подключить SSID»</b> ниже и отправьте строку боту (бот сразу удалит сообщение с токеном из чата).`;

    return {
      text,
      reply_markup: {
        inline_keyboard: [
          [{ text: '🔑 Подключить SSID (Pocket Option)', callback_data: 'otc:connect' }],
          [{ text: '⬅️ Главное меню', callback_data: 'menu:home' }],
        ],
      },
    };
  }

  const masked = maskPocketSsid(ssid);
  const balLine =
    typeof accountOverride?.balance === 'number'
      ? `\n💰 <b>Баланс аккаунта:</b> $${accountOverride.balance.toFixed(2)}`
      : '';
  const regionLine = accountOverride?.region
    ? `\n🌐 <b>Сервер:</b> ${escapeTgHtml(accountOverride.region)}`
    : '';
  const tfButtons: Timeframe[] = ['1m', '5m', '15m', '30m', '1h'];

  const text =
    `<b>⚡ OTC Трейдинг · Pocket Option</b>\n\n` +
    `📌 <b>Статус:</b> 🟢 Подключено (<code>${escapeTgHtml(masked)}</code>)${balLine}${regionLine}\n` +
    `⏱️ <b>Таймфрейм OTC:</b> ${escapeTgHtml(otcTf)} (экспирация ${escapeTgHtml(
      getBinaryExpiryHint(otcTf)
    )})\n\n` +
    `Выберите категорию OTC-активов или запустите автопоиск лучшего OTC-входа:`;

  return {
    text,
    reply_markup: {
      inline_keyboard: [
        [{ text: `🎯 Лучший OTC-сигнал (${otcTf})`, callback_data: 'otc:best' }],
        [
          { text: `💱 Валюты OTC (${nFx})`, callback_data: 'otc:cat:otc_fx' },
          { text: `🛢️ Сырьё и Акции OTC (${nOther})`, callback_data: 'otc:cat:otc_other' },
        ],
        [
          { text: `EUR/USD OTC`, callback_data: `otc:ana:0:${otcTf}` },
          { text: `GBP/USD OTC`, callback_data: `otc:ana:1:${otcTf}` },
          { text: `XAU/USD OTC`, callback_data: `otc:ana:23:${otcTf}` },
        ],
        tfButtons.map((t) => ({
          text: t === otcTf ? `[${t}]` : t,
          callback_data: `otc:tf:${t}`,
        })),
        [
          { text: '🔄 Проверить связь', callback_data: 'otc:verify' },
          { text: '🔑 Сменить SSID', callback_data: 'otc:connect' },
        ],
        [
          { text: '🗑 Удалить SSID', callback_data: 'otc:disconnect' },
          { text: '⬅️ Меню', callback_data: 'menu:home' },
        ],
      ],
    },
  };
}

function buildOtcCategoryKeyboard(cat: OtcCategory) {
  const items = getPocketOtcByCategory(cat);
  const cols = 2;
  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  for (let i = 0; i < items.length; i += cols) {
    rows.push(
      items.slice(i, i + cols).map((item) => {
        const idx = POCKET_OTC_INSTRUMENTS.findIndex((p) => p.symbol === item.symbol);
        return {
          text: item.label,
          callback_data: `otc:p:${idx}`,
        };
      })
    );
  }
  rows.push([
    { text: '🎯 Лучший OTC-сигнал', callback_data: 'otc:best' },
    { text: '⚡ OTC Меню', callback_data: 'menu:otc' },
  ]);
  return { inline_keyboard: rows };
}

function buildOtcTimeframesKeyboard(idx: number) {
  const tfs: Timeframe[] = ['1m', '5m', '15m', '30m', '1h'];
  const inst = POCKET_OTC_INSTRUMENTS[idx];
  const cat = inst?.category ?? 'otc_fx';
  return {
    inline_keyboard: [
      tfs.map((tf) => ({
        text: tf,
        callback_data: `otc:ana:${idx}:${tf}`,
      })),
      [
        { text: '📂 Назад к OTC-парам', callback_data: `otc:cat:${cat}` },
        { text: '⚡ OTC Меню', callback_data: 'menu:otc' },
      ],
    ],
  };
}

function buildOtcAnalysisKeyboard(
  idx: number,
  asset: string,
  activeTf: Timeframe,
  isWatchActive = false
) {
  const tfs: Timeframe[] = ['1m', '5m', '15m', '30m', '1h'];
  const cat = POCKET_OTC_INSTRUMENTS[idx]?.category ?? 'otc_fx';
  return {
    inline_keyboard: [
      [
        ...tfs.map((tf) => ({
          text: tf === activeTf ? `[${tf}]` : tf,
          callback_data: `otc:ana:${idx}:${tf}`,
        })),
        { text: '🔄', callback_data: `otc:ana:${idx}:${activeTf}` },
      ],
      [
        { text: '📸 График EMA/RSI', callback_data: `otc:pic:${idx}:${activeTf}` },
        isWatchActive
          ? { text: '🔕 Стоп автосигнал', callback_data: 'watch:off' }
          : { text: `🔔 Заранее (${activeTf})`, callback_data: `otc:w:${idx}:${activeTf}` },
      ],
      [
        { text: '🎯 Лучший OTC', callback_data: 'otc:best' },
        { text: '📂 OTC Пары', callback_data: `otc:cat:${cat}` },
        { text: '⚡ OTC Меню', callback_data: 'menu:otc' },
      ],
    ],
  };
}

function parseQuickOtcCommand(rawText: string): { idx: number; symbol: string; tf: Timeframe } | null {
  const cleaned = rawText.trim().toUpperCase().replace(/^\//, '');
  if (!cleaned.includes('OTC')) return null;
  const tokens = cleaned.replace(/_/g, ' ').split(/\s+/).filter(Boolean);
  const tfToken = tokens.find((t) => ALLOWED_TIMEFRAMES.has(t.toLowerCase() as Timeframe));
  const tf: Timeframe = tfToken ? (tfToken.toLowerCase() as Timeframe) : '1m';
  const baseToken = tokens.filter((t) => t !== 'OTC' && t !== tfToken).join('');
  if (!baseToken) return null;

  for (let idx = 0; idx < POCKET_OTC_INSTRUMENTS.length; idx++) {
    const inst = POCKET_OTC_INSTRUMENTS[idx];
    const upperSym = inst.symbol.toUpperCase();
    const symNoOtc = upperSym.replace('_OTC', '').replace('#', '');
    if (
      baseToken === symNoOtc ||
      `${baseToken}_OTC` === upperSym ||
      inst.aliases.some((a) => a.toUpperCase().replace(/[/_]/g, '') === baseToken.replace('/', ''))
    ) {
      return { idx, symbol: inst.symbol, tf };
    }
  }
  return null;
}

function parseQuickPairCommand(rawText: string): { symbol: string; tf: Timeframe } | null {
  const cleaned = rawText.trim().toUpperCase().replace(/^\//, '');
  const tokens = cleaned.split(/\s+/);
  if (tokens.length === 0) return null;

  let matchedSymbol: string | null = null;
  const first = tokens[0];
  for (const inst of MARKET_INSTRUMENTS) {
    const symNoSlash = inst.symbol.replace('/', '');
    const base = inst.symbol.split('/')[0];
    if (
      first === inst.symbol ||
      first === symNoSlash ||
      first === base ||
      first === `${base}USDT` ||
      first === inst.bybitSymbol ||
      first === inst.binanceSymbol ||
      inst.aliases?.includes(first)
    ) {
      matchedSymbol = inst.symbol;
      break;
    }
  }
  if (!matchedSymbol) return null;

  const second = tokens[1]?.toLowerCase() as Timeframe | undefined;
  const tf: Timeframe = second && ALLOWED_TIMEFRAMES.has(second) ? second : '15m';
  return { symbol: matchedSymbol, tf };
}

const tgPollerDiag = {
  startedAt: null as string | null,
  webhookUrl: null as string | null,
  lastPollOkAt: null as string | null,
  lastErrorCode: null as number | null,
  lastErrorDesc: null as string | null,
  lastSendOkAt: null as string | null,
  lastSendError: null as string | null,
  conflictCount: 0,
  updatesCount: 0,
  callbacksCount: 0,
  lastCallbackAt: null as string | null,
  lastCallbackData: null as string | null,
};

function startTelegramBotPoller() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return;

  tgPollerDiag.startedAt = formatTimestamp();
  let offset = 0;
  let stopped = false;
  let activePollAbort: AbortController | null = null;

  let watchInterval: ReturnType<typeof setInterval> | null = null;
  const stopPoller = () => {
    stopped = true;
    activePollAbort?.abort();
    if (watchInterval) {
      clearInterval(watchInterval);
      watchInterval = null;
    }
  };
  process.once('SIGINT', stopPoller);
  process.once('SIGTERM', stopPoller);

  const sendOrEdit = async (
    chatId: string | number,
    messageId: number | undefined,
    text: string,
    reply_markup?: Record<string, unknown>
  ) => {
    try {
      if (messageId) {
        let edited = await tgApiCall(token, 'editMessageText', {
          chat_id: chatId,
          message_id: messageId,
          text,
          parse_mode: 'HTML',
          reply_markup,
        });
        if (edited.error_code === 429) {
          const waitMs = Math.min(5000, Math.max(1000, (edited.parameters?.retry_after ?? 1) * 1000));
          await new Promise((r) => setTimeout(r, waitMs));
          edited = await tgApiCall(token, 'editMessageText', {
            chat_id: chatId,
            message_id: messageId,
            text,
            parse_mode: 'HTML',
            reply_markup,
          });
        }
        if (edited.ok || edited.description?.includes('message is not modified')) {
          tgPollerDiag.lastSendOkAt = formatTimestamp();
          tgPollerDiag.lastSendError = null;
          return;
        }
        tgPollerDiag.lastSendError = `${edited.error_code ?? ''}: ${edited.description ?? 'edit failed'}`;
        console.error('Telegram editMessageText error:', edited.error_code, edited.description);
        if (edited.description?.includes("can't parse entities")) {
          const plainEdited = await tgApiCall(token, 'editMessageText', {
            chat_id: chatId,
            message_id: messageId,
            text: text.replace(/<[^>]+>/g, ''),
            reply_markup,
          });
          if (plainEdited.ok || plainEdited.description?.includes('message is not modified')) {
            tgPollerDiag.lastSendOkAt = formatTimestamp();
            tgPollerDiag.lastSendError = null;
            return;
          }
        }
      }

      let sent = await tgApiCall(token, 'sendMessage', {
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
        reply_markup,
      });
      if (sent.error_code === 429) {
        const waitMs = Math.min(5000, Math.max(1000, (sent.parameters?.retry_after ?? 1) * 1000));
        await new Promise((r) => setTimeout(r, waitMs));
        sent = await tgApiCall(token, 'sendMessage', {
          chat_id: chatId,
          text,
          parse_mode: 'HTML',
          reply_markup,
        });
      }
      if (sent.ok) {
        tgPollerDiag.lastSendOkAt = formatTimestamp();
        tgPollerDiag.lastSendError = null;
        return;
      }
      tgPollerDiag.lastSendError = `${sent.error_code ?? ''}: ${sent.description ?? 'send failed'}`;
      console.error('Telegram sendMessage error:', sent.error_code, sent.description);
      if (sent.description?.includes("can't parse entities")) {
        const plainSent = await tgApiCall(token, 'sendMessage', {
          chat_id: chatId,
          text: text.replace(/<[^>]+>/g, ''),
          reply_markup,
        });
        if (plainSent.ok) {
          tgPollerDiag.lastSendOkAt = formatTimestamp();
          tgPollerDiag.lastSendError = null;
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Telegram network error';
      tgPollerDiag.lastSendError = msg;
      console.error('Telegram sendOrEdit exception:', msg);
    }
  };

  const activeIdealScans = new Set<string>();

  const getIdealCooldownMs = (tf: Timeframe): number => {
    switch (tf) {
      case '1m':
        return 3 * 60_000;
      case '5m':
        return 5 * 60_000;
      case '15m':
        return 10 * 60_000;
      case '30m':
        return 15 * 60_000;
      case '1h':
        return 30 * 60_000;
      default:
        return 60 * 60_000;
    }
  };

  const isIdealMatch = (
    item: {
      pick: IdealTradePick;
      analysis: Awaited<ReturnType<typeof analyzePairForOutput>>;
    },
    minScore: number
  ): boolean => {
    if (item.analysis.formatted.verdict === 'NEUTRAL') return false;
    const maxOpp = minScore >= 5 ? 1 : 2;
    const minLead = minScore >= 6 ? 4 : minScore === 5 ? 3 : 2;
    return (
      item.pick.activeScore >= minScore &&
      item.pick.opposingScore <= maxOpp &&
      item.pick.activeScore - item.pick.opposingScore >= minLead
    );
  };

  const runIdealBroadcastScan = async (
    chatId: string,
    opts?: { forceNow?: boolean; messageId?: number }
  ) => {
    const st = getTgChatState(chatId);
    const ib = st.idealBroadcast;
    if (ib.symbols.length === 0) {
      if (opts?.forceNow) {
        const view = buildIdealPairsOverviewView(chatId);
        await sendOrEdit(
          chatId,
          opts.messageId,
          `⚠️ <b>Сначала выберите хотя бы 1 пару для поиска</b>\n\n${view.text}`,
          view.reply_markup
        );
      }
      return;
    }
    if (activeIdealScans.has(chatId)) return;
    activeIdealScans.add(chatId);
    try {
      const { valid, topPicks, scannedCount } = await evaluateIdealMarketSetups(
        ib.timeframe,
        st.network,
        ib.symbols,
        st.input.stopLossPct / 100,
        st.input.takeProfitPct / 100
      );

      const nowMs = Date.now();
      const cooldownMs = getIdealCooldownMs(ib.timeframe);
      const idealList = valid.filter((v) => isIdealMatch(v, ib.minScore));

      const freshDeals = opts?.forceNow
        ? idealList
        : idealList.filter((v) => {
            const prev = ib.lastSentBySymbol[v.pick.symbol];
            if (!prev) return true;
            if (prev.dir !== v.pick.direction) return true;
            return nowMs - prev.sentAt >= cooldownMs;
          });

      if (freshDeals.length === 0) {
        if (opts?.forceNow) {
          const closest = topPicks
            .map(
              (p, idx) =>
                `${idx + 1}. <b>${escapeTgHtml(p.symbol)}</b> — ${
                  p.direction === 'BUY' ? '🟢 Покупка' : '🔴 Продажа'
                } (${p.activeScore}/9, против ${p.opposingScore})`
            )
            .join('\n');
          const emptyMsg =
            `📡 <b>ПРОВЕРКА ИДЕАЛЬНЫХ СДЕЛОК (${escapeTgHtml(ib.timeframe)})</b>\n\n` +
            `Проверено выбранных пар: <b>${scannedCount}</b>\n` +
            `Сейчас ни одна пара не дотягивает до строгого фильтра <b>${ib.minScore}+/9</b>.\n\n` +
            `🔎 <b>Ближайшие варианты сейчас:</b>\n${closest}\n\n` +
            (ib.enabled
              ? `<i>Рассылка активна — как только появится идеальная точка входа, сразу пришлю сигнал.</i>`
              : `<i>Включите рассылку, чтобы бот сам присылал идеальные входы.</i>`);
          const altRow = topPicks.map((p) => ({
            text: `${p.direction === 'BUY' ? '🟢' : '🔴'} ${p.symbol}`,
            callback_data: `ana:${p.symbol}:${p.timeframe}`,
          }));
          await sendOrEdit(chatId, opts.messageId, emptyMsg, {
            inline_keyboard: [
              altRow,
              [
                {
                  text: ib.enabled ? '🔕 Стоп рассылку' : '🔔 Включить рассылку',
                  callback_data: 'idl:tog',
                },
                { text: '🔄 Проверить снова', callback_data: 'idl:now' },
              ],
              [
                { text: `⚙️ Пары (${ib.symbols.length})`, callback_data: 'idl:pairs' },
                { text: '📡 Настройки', callback_data: 'menu:ideal' },
              ],
            ],
          });
        }
        return;
      }

      const topDeals = freshDeals.slice(0, 3);
      const lead = topDeals[0];
      const { formatted, closedCandles, market } = lead.analysis;
      const sourceNote = formatMarketOriginLabel(market.source);

      for (const d of topDeals) {
        ib.lastSentBySymbol[d.pick.symbol] = {
          dir: d.pick.direction,
          sentAt: nowMs,
        };
      }
      scheduleSaveTgChatStates();

      const extraBlock =
        topDeals.length > 1
          ? `\n\n🔥 <b>Ещё идеальные входы сейчас (${topDeals.length - 1}):</b>\n` +
            topDeals
              .slice(1)
              .map(
                (d) =>
                  `• <b>${escapeTgHtml(d.pick.symbol)}</b> — ${
                    d.pick.direction === 'BUY' ? '🟢 ПОВЫШЕНИЕ ⬆️' : '🔴 ПОНИЖЕНИЕ ⬇️'
                  } (${d.pick.activeScore}/9, против ${d.pick.opposingScore}${
                    d.pick.rsi14 !== null ? `, RSI ${d.pick.rsi14.toFixed(1)}` : ''
                  })`
              )
              .join('\n')
          : '';

      const alertText =
        `📡 <b>РАССЫЛКА · ИДЕАЛЬНАЯ СДЕЛКА (${escapeTgHtml(ib.timeframe)})</b>\n` +
        `<i>Найдено: ${freshDeals.length} из ${scannedCount} выбранных пар · Порог ${ib.minScore}+/9</i>\n\n` +
        `${formatted.telegramText}` +
        `${extraBlock}\n\n` +
        `<i>Источник: ${escapeTgHtml(sourceNote)} (${closedCandles.length} закр. свечей)</i>`;

      const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];
      if (topDeals.length > 1) {
        keyboard.push(
          topDeals.slice(1).map((d) => ({
            text: `${d.pick.direction === 'BUY' ? '🟢' : '🔴'} ${d.pick.symbol} (${
              d.pick.activeScore
            }/9)`,
            callback_data: `ana:${d.pick.symbol}:${ib.timeframe}`,
          }))
        );
      }
      keyboard.push([
        {
          text: ib.enabled ? '🔕 Стоп рассылку' : '🔔 Включить рассылку',
          callback_data: 'idl:tog',
        },
        { text: '🔄 Проверить снова', callback_data: 'idl:now' },
      ]);
      keyboard.push([
        { text: `⚙️ Пары (${ib.symbols.length})`, callback_data: 'idl:pairs' },
        { text: '📡 Настройки', callback_data: 'menu:ideal' },
        { text: '🧮 Баланс', callback_data: 'menu:calc' },
      ]);

      await sendOrEdit(chatId, opts?.forceNow ? opts.messageId : undefined, alertText, {
        inline_keyboard: [
          [
            {
              text:
                lead.pick.direction === 'BUY'
                  ? `🟢 Войти ${lead.pick.symbol} ↑`
                  : `🔴 Войти ${lead.pick.symbol} ↓`,
              callback_data: `topen:${lead.pick.symbol}:${ib.timeframe}:${lead.pick.direction}`,
            },
            { text: '📸 График', callback_data: `chart:${lead.pick.symbol}:${ib.timeframe}` },
          ],
          ...keyboard,
        ],
      });

      if (st.sendChartScreenshots) {
        const png = renderTradeChartPng({
          symbol: lead.pick.symbol,
          timeframe: ib.timeframe,
          candles: lead.analysis.enriched,
          mode: 'SIGNAL',
          direction: lead.pick.direction,
          entryPrice: lead.analysis.market.livePrice,
          slPrice: lead.analysis.formatted.slPrice,
          tpPrice: lead.analysis.formatted.tpPrice,
          scoreLabel: `SCORE ${lead.pick.activeScore}/9`,
        });
        await tgSendPhoto(
          token,
          chatId,
          png,
          `📸 <b>${escapeTgHtml(lead.pick.symbol)} (${escapeTgHtml(ib.timeframe)})</b> · ${
            lead.pick.direction === 'BUY' ? '🟢 ВВЕРХ' : '🔴 ВНИЗ'
          } (${lead.pick.activeScore}/9)\nEMA9 / EMA21 / RSI(14) · Цена ${lead.analysis.market.livePrice.toFixed(4)}`
        ).catch(() => {});
      }
    } catch (err) {
      if (opts?.forceNow) {
        const msg =
          err instanceof Error ? err.message : 'Не удалось проверить выбранные пары';
        await sendOrEdit(
          chatId,
          undefined,
          `⚠️ ${escapeTgHtml(msg)}`,
          buildIdealBroadcastView(chatId).reply_markup
        );
      } else {
        console.error('Telegram ideal broadcast error:', err);
      }
    } finally {
      activeIdealScans.delete(chatId);
    }
  };

  const handleBestSetupRequest = async (
    chatId: string,
    messageId: number | undefined,
    tf?: Timeframe,
    scopeOverride?: BestPickScope
  ) => {
    const st = getTgChatState(chatId);
    const activeTf = tf ?? st.idealBroadcast.timeframe ?? '15m';
    const activeScope: BestPickScope = scopeOverride ?? st.bestScope ?? 'all';
    const selectedSyms = resolveScopeSymbols(st, activeScope);
    const scopeLabel = formatScopeLabel(activeScope, st.idealBroadcast.symbols.length);
    const markBestCat = (target: BestPickScope, label: string) =>
      activeScope === target ? `[${label}]` : label;

    try {
      const { winner, topPicks, scannedCount } = await evaluateIdealMarketSetups(
        activeTf,
        st.network,
        selectedSyms,
        st.input.stopLossPct / 100,
        st.input.takeProfitPct / 100
      );
      const bestPick = topPicks[0];
      const { formatted, closedCandles, market } = winner.analysis;
      const sourceNote = formatMarketOriginLabel(market.source);
      const dirLabel =
        bestPick.direction === 'BUY' ? 'ПОКУПКА (ВВЕРХ ⬆️)' : 'ПРОДАЖА (ВНИЗ ⬇️)';

      const othersLine = topPicks
        .map(
          (p, idx) =>
            `${idx + 1}. <b>${escapeTgHtml(p.symbol)}</b> — ${
              p.direction === 'BUY' ? '🟢 Покупка' : '🔴 Продажа'
            } (${p.activeScore}/9, против ${p.opposingScore})`
        )
        .join('\n');

      const body =
        `🏆 <b>АВТОВЫБОР ИДЕАЛЬНОЙ СДЕЛКИ</b>\n` +
        `📂 <b>Область:</b> ${escapeTgHtml(scopeLabel)}\n` +
        `<i>Проверено: ${scannedCount} · Статус: ${escapeTgHtml(
          bestPick.qualityLabel
        )} (${dirLabel})</i>\n\n` +
        `${formatted.telegramText}\n\n` +
        `📋 <b>Топ-3 (${escapeTgHtml(activeTf)}):</b>\n${othersLine}\n\n` +
        `<i>Источник: ${escapeTgHtml(sourceNote)} (${closedCandles.length} закр. свечей)</i>`;

      const altButtons = topPicks.slice(1).map((p) => ({
        text: `${p.direction === 'BUY' ? '🟢' : '🔴'} ${p.symbol} (${p.activeScore}/9)`,
        callback_data: `ana:${p.symbol}:${p.timeframe}`,
      }));

      const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];
      if (altButtons.length > 0) keyboard.push(altButtons);
      keyboard.push([
        {
          text:
            bestPick.direction === 'BUY'
              ? `🟢 Вход ${bestPick.symbol} ↑`
              : `🔴 Вход ${bestPick.symbol} ↓`,
          callback_data: `topen:${bestPick.symbol}:${activeTf}:${bestPick.direction}`,
        },
        { text: '📸 График EMA/RSI', callback_data: `chart:${bestPick.symbol}:${activeTf}` },
      ]);
      keyboard.push([
        { text: '1m', callback_data: `ana:${bestPick.symbol}:1m` },
        { text: '5m', callback_data: `ana:${bestPick.symbol}:5m` },
        { text: '15m', callback_data: `ana:${bestPick.symbol}:15m` },
        { text: '30m', callback_data: `ana:${bestPick.symbol}:30m` },
        { text: '1h', callback_data: `ana:${bestPick.symbol}:1h` },
      ]);
      keyboard.push([
        { text: markBestCat('all', '🌐 Все'), callback_data: 'best:cat:all' },
        { text: markBestCat('crypto', '🪙 Крипта'), callback_data: 'best:cat:crypto' },
        { text: markBestCat('fx', '💱 Валюты'), callback_data: 'best:cat:fx' },
      ]);
      keyboard.push([
        { text: markBestCat('commodities', '🛢️ Сырьё'), callback_data: 'best:cat:commodities' },
        { text: markBestCat('stocks', '📈 Акции'), callback_data: 'best:cat:stocks' },
        { text: markBestCat('custom', '⚙️ Свои'), callback_data: 'best:cat:custom' },
      ]);
      keyboard.push([
        { text: '🔄 Обновить', callback_data: 'menu:best' },
        { text: '🧪 Тест 3–6м', callback_data: `bt:sym:${bestPick.symbol}` },
        { text: '⚙️ Настройки', callback_data: 'menu:settings' },
      ]);

      await sendOrEdit(chatId, messageId, body, { inline_keyboard: keyboard });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Не удалось подобрать лучшую сделку';
      await sendOrEdit(chatId, undefined, `⚠️ ${escapeTgHtml(msg)}`, buildMainMenuKeyboard());
    }
  };

  const handleAnalysisRequest = async (
    chatId: string,
    messageId: number | undefined,
    symbol: string,
    tf: Timeframe
  ) => {
    const st = getTgChatState(chatId);
    try {
      const { formatted, closedCandles, market } = await analyzePairForOutput(
        symbol,
        tf,
        st.network,
        st.input.stopLossPct / 100,
        st.input.takeProfitPct / 100
      );
      const sourceNote = formatMarketOriginLabel(market.source);
      const isWatchingThis =
        st.watch.enabled && st.watch.symbol === symbol && st.watch.timeframe === tf;
      const openTrade = st.trackedTrades.find((t) => t.symbol === symbol);
      const leadHint = MINUTE_ALIGNED_TFS.has(tf)
        ? 'Нажмите «🔔 Заранее», чтобы бот присылал прогноз за ~15 сек до ближайшей минуты входа.'
        : 'Нажмите «🔔 Заранее», чтобы бот сам прислал прогноз за ~25 сек до новой свечи.';
      const body =
        `${formatted.telegramText}\n\n` +
        `<i>Источник: ${escapeTgHtml(sourceNote)} (${closedCandles.length} закр. свечей)\n` +
        `${leadHint}</i>`;

      await sendOrEdit(
        chatId,
        messageId,
        body,
        buildAnalysisInlineKeyboard(symbol, tf, isWatchingThis, openTrade)
      );
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Не удалось загрузить рыночные котировки';
      await sendOrEdit(chatId, undefined, `⚠️ ${escapeTgHtml(msg)}`, buildPairsKeyboard());
    }
  };

  const handleSendChartSnapshot = async (
    chatId: string,
    symbol: string,
    tf: Timeframe
  ) => {
    const st = getTgChatState(chatId);
    try {
      const { enriched, formatted, market } = await analyzePairForOutput(
        symbol,
        tf,
        st.network,
        st.input.stopLossPct / 100,
        st.input.takeProfitPct / 100
      );
      const openTrade = st.trackedTrades.find((t) => t.symbol === symbol);
      const dir: 'BUY' | 'SELL' =
        openTrade?.direction ?? (formatted.verdict === 'DOWN' ? 'SELL' : 'BUY');
      const png = renderTradeChartPng({
        symbol,
        timeframe: tf,
        candles: enriched,
        mode: openTrade ? 'ENTRY' : 'SIGNAL',
        direction: dir,
        entryPrice: openTrade?.entryPrice ?? market.livePrice,
        entryTs: openTrade?.openedAtTs,
        slPrice: openTrade?.slPrice ?? formatted.slPrice,
        tpPrice: openTrade?.tpPrice ?? formatted.tpPrice,
        scoreLabel: `SCORE ${formatted.activeScore}/9`,
      });
      const caption =
        `📸 <b>${escapeTgHtml(symbol)} (${escapeTgHtml(tf)})</b> · Цена: <code>${market.livePrice.toFixed(4)}</code>\n` +
        `EMA9 / EMA21 / RSI(14): ${formatted.indicators.rsi14 !== null ? formatted.indicators.rsi14.toFixed(1) : '—'}\n` +
        `🎯 TP: <code>${(openTrade?.tpPrice ?? formatted.tpPrice).toFixed(4)}</code> · 🛑 SL: <code>${(openTrade?.slPrice ?? formatted.slPrice).toFixed(4)}</code>`;
      await tgSendPhoto(
        token,
        chatId,
        png,
        caption,
        buildAnalysisInlineKeyboard(
          symbol,
          tf,
          st.watch.enabled && st.watch.symbol === symbol && st.watch.timeframe === tf,
          openTrade
        )
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Не удалось построить скриншот графика';
      await sendOrEdit(chatId, undefined, `⚠️ ${escapeTgHtml(msg)}`);
    }
  };

  const handleOpenTrackedTrade = async (
    chatId: string,
    symbol: string,
    tf: Timeframe,
    direction: 'BUY' | 'SELL'
  ) => {
    const st = getTgChatState(chatId);
    const existing = st.trackedTrades.find((t) => t.symbol === symbol);
    if (existing) {
      const view = buildTrackedTradesView(chatId);
      await sendOrEdit(
        chatId,
        undefined,
        `ℹ️ Сделка по <b>${escapeTgHtml(symbol)}</b> уже открыта.\n\n${view.text}`,
        view.reply_markup
      );
      return;
    }

    try {
      const { enriched, market, formatted } = await analyzePairForOutput(
        symbol,
        tf,
        st.network,
        st.input.stopLossPct / 100,
        st.input.takeProfitPct / 100
      );
      const entryPrice = market.livePrice;
      const slPct = st.input.stopLossPct / 100;
      const tpPct = st.input.takeProfitPct / 100;
      const slPrice = direction === 'BUY' ? entryPrice * (1 - slPct) : entryPrice * (1 + slPct);
      const tpPrice = direction === 'BUY' ? entryPrice * (1 + tpPct) : entryPrice * (1 - tpPct);
      const alloc = calculateBalanceAllocation(st.input, entryPrice);
      const trade: TgTrackedTrade = {
        id: `tr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
        symbol,
        timeframe: tf,
        direction,
        entryPrice,
        slPrice,
        tpPrice,
        entryUsd: alloc.effectiveEntryUsdt,
        openedAtTs: Date.now(),
        lastCheckedTs: Date.now(),
      };
      st.trackedTrades.push(trade);
      scheduleSaveTgChatStates();

      const png = renderTradeChartPng({
        symbol,
        timeframe: tf,
        candles: enriched,
        mode: 'ENTRY',
        direction,
        entryPrice,
        entryTs: trade.openedAtTs,
        slPrice,
        tpPrice,
        scoreLabel: `IN $${trade.entryUsd.toFixed(2)}`,
      });
      const caption =
        `📈 <b>ВХОД В СДЕЛКУ · ${escapeTgHtml(symbol)} (${escapeTgHtml(tf)})</b>\n` +
        `Направление: ${direction === 'BUY' ? '🟢 ВВЕРХ (BUY)' : '🔴 ВНИЗ (SELL)'}\n` +
        `💰 Вход: <code>${entryPrice.toFixed(4)}</code> · Объём: <b>$${trade.entryUsd.toFixed(2)}</b>\n` +
        `🎯 TP: <code>${tpPrice.toFixed(4)}</code> (+$${alloc.potentialProfitUsdt.toFixed(2)})\n` +
        `🛑 SL: <code>${slPrice.toFixed(4)}</code> (-$${alloc.riskUsdt.toFixed(2)})\n` +
        `📐 EMA9/EMA21/RSI(14): ${formatted.indicators.rsi14 !== null ? formatted.indicators.rsi14.toFixed(1) : '—'}\n\n` +
        `<i>Бот следит за ценой и пришлёт скриншот при выходе по TP/SL.</i>`;

      await tgSendPhoto(token, chatId, png, caption, {
        inline_keyboard: [
          [
            { text: '🔒 Закрыть сделку сейчас', callback_data: `tclose:${trade.id}` },
            { text: '📸 Обновить график', callback_data: `chart:${symbol}:${tf}` },
          ],
          [
            { text: '📊 Все сделки', callback_data: 'menu:trades' },
            { text: '⬅️ Меню', callback_data: 'menu:home' },
          ],
        ],
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Не удалось открыть сделку';
      await sendOrEdit(chatId, undefined, `⚠️ ${escapeTgHtml(msg)}`);
    }
  };

  const handleCloseTrackedTrade = async (
    chatId: string,
    tradeId: string,
    exitPriceOverride?: number,
    closeReason = '🔒 Закрыто вручную'
  ) => {
    const st = getTgChatState(chatId);
    const idx = st.trackedTrades.findIndex((t) => t.id === tradeId);
    if (idx === -1) return;
    const trade = st.trackedTrades[idx];
    st.trackedTrades.splice(idx, 1);
    scheduleSaveTgChatStates();

    try {
      const { enriched, market, formatted } = await analyzePairForOutput(
        trade.symbol,
        trade.timeframe,
        st.network,
        st.input.stopLossPct / 100,
        st.input.takeProfitPct / 100
      );
      const exitPrice = exitPriceOverride ?? market.livePrice;
      const movePct =
        trade.direction === 'BUY'
          ? (exitPrice - trade.entryPrice) / trade.entryPrice
          : (trade.entryPrice - exitPrice) / trade.entryPrice;
      const pnlPct = movePct * 100;
      const pnlUsdt = trade.entryUsd * movePct;

      const png = renderTradeChartPng({
        symbol: trade.symbol,
        timeframe: trade.timeframe,
        candles: enriched,
        mode: 'EXIT',
        direction: trade.direction,
        entryPrice: trade.entryPrice,
        entryTs: trade.openedAtTs,
        exitPrice,
        exitTs: Date.now(),
        slPrice: trade.slPrice,
        tpPrice: trade.tpPrice,
        pnlUsdt,
        pnlPct,
        scoreLabel: pnlUsdt >= 0 ? 'EXIT WIN' : 'EXIT LOSS',
      });
      const sign = pnlUsdt >= 0 ? '+' : '';
      const emoji = pnlUsdt >= 0 ? '✅' : '❌';
      const caption =
        `${emoji} <b>ВЫХОД ИЗ СДЕЛКИ · ${escapeTgHtml(trade.symbol)} (${escapeTgHtml(trade.timeframe)})</b>\n` +
        `Причина: <b>${escapeTgHtml(closeReason)}</b>\n` +
        `Вход: <code>${trade.entryPrice.toFixed(4)}</code> → Выход: <code>${exitPrice.toFixed(4)}</code>\n` +
        `💵 <b>Результат:</b> ${sign}$${pnlUsdt.toFixed(2)} (${sign}${pnlPct.toFixed(2)}%)\n` +
        `📐 RSI(14): ${formatted.indicators.rsi14 !== null ? formatted.indicators.rsi14.toFixed(1) : '—'}`;

      await tgSendPhoto(token, chatId, png, caption, {
        inline_keyboard: [
          [
            { text: `🔄 Новый анализ ${trade.symbol}`, callback_data: `ana:${trade.symbol}:${trade.timeframe}` },
            { text: '🧪 Тест 3–6м', callback_data: `bt:sym:${trade.symbol}` },
          ],
          [
            { text: '📊 Сделки', callback_data: 'menu:trades' },
            { text: '⬅️ Меню', callback_data: 'menu:home' },
          ],
        ],
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Сделка закрыта, но не удалось загрузить график';
      await sendOrEdit(chatId, undefined, `ℹ️ ${escapeTgHtml(msg)}`, buildMainMenuKeyboard());
    }
  };

  const handleBacktestRequest = async (
    chatId: string,
    messageId: number | undefined,
    action: 'run' | 'cmp' | 'pic' = 'run'
  ) => {
    const st = getTgChatState(chatId);
    const bt = st.backtest;
    try {
      const hist = await fetchHistoricalKlines(bt.symbol, bt.timeframe, st.network, bt.months);
      const baseParams = {
        symbol: bt.symbol,
        timeframe: (bt.timeframe === '1m' || bt.timeframe === '5m' ? '15m' : bt.timeframe) as Timeframe,
        months: bt.months,
        minScore: bt.minScore,
        indicatorPreset: bt.indicatorPreset,
        calcInput: st.input,
      };
      const res = runHistoryBacktest(hist.candles, baseParams);

      if (action === 'pic') {
        const png = renderBacktestChartPng({
          symbol: res.symbol,
          timeframe: res.timeframe,
          monthsLabel: `${bt.months}M`,
          startBalance: res.startBalance,
          endBalance: res.endBalance,
          winRatePct: res.winRatePct,
          totalTrades: res.totalTrades,
          equityCurve: res.equityCurve,
        });
        const sign = res.netProfitUsdt >= 0 ? '+' : '';
        await tgSendPhoto(
          token,
          chatId,
          png,
          `📈 <b>График теста ${escapeTgHtml(res.symbol)} (${escapeTgHtml(res.timeframe)}, ${bt.months} мес)</b>\n` +
            `Баланс: $${res.startBalance.toFixed(2)} → <b>$${res.endBalance.toFixed(2)}</b> (${sign}${res.netProfitPct.toFixed(1)}%)\n` +
            `Сделок: ${res.totalTrades} · Win Rate: <b>${res.winRatePct.toFixed(1)}%</b>`,
          buildBacktestKeyboard(st)
        );
        return;
      }

      if (action === 'cmp') {
        const rows = runPresetComparison(hist.candles, baseParams);
        const lines = rows.map((r, i) => {
          const s = r.result.netProfitPct >= 0 ? '+' : '';
          return (
            `${i + 1}. <b>${escapeTgHtml(r.title)}</b>\n` +
            `   WR <b>${r.result.winRatePct.toFixed(1)}%</b> (${r.result.wins}/${r.result.totalTrades}) · Прибыль <b>${s}${r.result.netProfitPct.toFixed(1)}%</b> ($${r.result.endBalance.toFixed(2)}) · DD ${r.result.maxDrawdownPct.toFixed(1)}%`
          );
        });
        const cmpText =
          `⚡ <b>СРАВНЕНИЕ ПРЕСЕТОВ НА ИСТОРИИ (${escapeTgHtml(res.symbol)}, ${escapeTgHtml(res.timeframe)}, ${res.actualDaysCovered} дн.)</b>\n` +
          `<i>Старт: $${res.startBalance.toFixed(2)} · Загружено ${res.candlesCount} свечей</i>\n\n` +
          lines.join('\n\n') +
          `\n\n<i>Переключайте кнопки ниже — пересчёт идёт мгновенно.</i>`;
        await sendOrEdit(chatId, messageId, cmpText, buildBacktestKeyboard(st));
        return;
      }

      const sign = res.netProfitUsdt >= 0 ? '+' : '';
      const coverageNote =
        res.actualDaysCovered < bt.months * 25
          ? ` (доступно ${res.actualDaysCovered} дн. на этом ТФ)`
          : ` (${res.actualDaysCovered} дн.)`;

      const text =
        `🧪 <b>ТЕСТ НА ИСТОРИИ · ${escapeTgHtml(res.symbol)} (${escapeTgHtml(res.timeframe)})</b>\n` +
        `📅 <b>Период:</b> ${bt.months} мес${coverageNote} · ${res.candlesCount} свечей\n` +
        `📐 <b>Индикаторы:</b> ${escapeTgHtml(res.indicatorLabel)}\n` +
        `🎯 <b>Фильтр:</b> От ${bt.minScore}/9 · SL ${st.input.stopLossPct}% / TP ${st.input.takeProfitPct}%\n\n` +
        `📊 <b>Всего сделок:</b> ${res.totalTrades} (✅ ${res.wins} / ❌ ${res.losses})\n` +
        `🏆 <b>Проходимость (Win Rate):</b> <b>${res.winRatePct.toFixed(1)}%</b>\n` +
        `💼 <b>Баланс:</b> $${res.startBalance.toFixed(2)} → <b>$${res.endBalance.toFixed(2)}</b> (${sign}$${res.netProfitUsdt.toFixed(2)} / ${sign}${res.netProfitPct.toFixed(1)}%)\n` +
        `⚖️ <b>Profit Factor:</b> ${res.profitFactor.toFixed(2)} · <b>Макс. просадка:</b> -${res.maxDrawdownPct.toFixed(1)}%\n\n` +
        `<i>Меняйте период, ТФ, силу, EMA/RSI или SL/TP кнопками ниже — результат обновится сразу. Другой актив: /bt XAU</i>`;

      await sendOrEdit(chatId, messageId, text, buildBacktestKeyboard(st));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Не удалось загрузить историю для теста';
      await sendOrEdit(chatId, messageId, `⚠️ ${escapeTgHtml(msg)}`, buildBacktestKeyboard(st));
    }
  };

  const handleOtcAnalysisRequest = async (
    chatId: string,
    messageId: number | undefined,
    idx: number,
    tf: Timeframe
  ) => {
    const inst = POCKET_OTC_INSTRUMENTS[idx];
    if (!inst) return;
    const st = getTgChatState(chatId);
    try {
      const { po, formatted, closedCandles } = await analyzeOtcPairForOutput(
        chatId,
        inst.symbol,
        tf,
        st.input.stopLossPct / 100,
        st.input.takeProfitPct / 100
      );
      const isWatchingThis =
        st.watch.enabled && st.watch.symbol === inst.symbol && st.watch.timeframe === tf;
      const payoutNote = po.payoutPct !== null ? ` · Выплата: <b>${po.payoutPct}%</b>` : '';
      const dirHint =
        formatted.verdict === 'UP'
          ? `⬆️ <b>Рекомендация (Pocket Option):</b> ВВЕРХ (CALL) · Экспирация ${escapeTgHtml(
              getBinaryExpiryHint(tf)
            )}`
          : formatted.verdict === 'DOWN'
          ? `⬇️ <b>Рекомендация (Pocket Option):</b> ВНИЗ (PUT) · Экспирация ${escapeTgHtml(
              getBinaryExpiryHint(tf)
            )}`
          : `⚖️ <b>Рекомендация (Pocket Option):</b> Подождать перевес или переключить OTC-пару`;
      const body =
        `⚡ <b>POCKET OPTION OTC</b>${payoutNote}\n` +
        `${dirHint}\n\n` +
        `${formatted.telegramText}\n\n` +
        `<i>Источник: Pocket Option (${escapeTgHtml(po.region)}, ${closedCandles.length} закр. свечей)</i>`;

      await sendOrEdit(
        chatId,
        messageId,
        body,
        buildOtcAnalysisKeyboard(idx, inst.symbol, tf, isWatchingThis)
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Не удалось загрузить OTC-котировки';
      const menu = buildOtcMenuView(chatId);
      await sendOrEdit(chatId, undefined, `⚠️ ${escapeTgHtml(msg)}`, menu.reply_markup);
    }
  };

  const handleOtcBestRequest = async (chatId: string, messageId: number | undefined) => {
    const st = getTgChatState(chatId);
    const tf = st.otcTimeframe ?? '1m';
    try {
      const { winner, topPicks, scannedCount } = await evaluateBestOtcSetups(chatId, tf);
      const idx = POCKET_OTC_INSTRUMENTS.findIndex((p) => p.symbol === winner.asset);
      const safeIdx = idx >= 0 ? idx : 0;
      const { po, formatted, closedCandles } = winner.analysis;
      const payoutNote = po.payoutPct !== null ? ` · Выплата: <b>${po.payoutPct}%</b>` : '';
      const topLines = topPicks
        .map(
          (p, i) =>
            `${i + 1}. <b>${escapeTgHtml(
              getPocketOtcInstrument(p.asset)?.label ?? p.asset
            )}</b> — ${p.direction === 'BUY' ? '🟢 Вверх' : '🔴 Вниз'} (${p.activeScore}/9, против ${
              p.opposingScore
            })`
        )
        .join('\n');
      const binaryLine =
        winner.direction === 'BUY'
          ? `⬆️ <b>Вход в Pocket Option:</b> ВВЕРХ (CALL) · ${escapeTgHtml(getBinaryExpiryHint(tf))}`
          : `⬇️ <b>Вход в Pocket Option:</b> ВНИЗ (PUT) · ${escapeTgHtml(getBinaryExpiryHint(tf))}`;

      const body =
        `🏆 <b>ЛУЧШАЯ OTC-СДЕЛКА (${escapeTgHtml(tf)})</b>${payoutNote}\n` +
        `<i>Проверено OTC-пар: ${scannedCount} · Сервер: ${escapeTgHtml(po.region)}</i>\n` +
        `${binaryLine}\n\n` +
        `${formatted.telegramText}\n\n` +
        `📋 <b>Топ-3 OTC (${escapeTgHtml(tf)}):</b>\n${topLines}\n\n` +
        `<i>Свечей проанализировано: ${closedCandles.length}</i>`;

      const altBtns = topPicks
        .slice(1)
        .map((p) => {
          const pIdx = POCKET_OTC_INSTRUMENTS.findIndex((m) => m.symbol === p.asset);
          return {
            text: `${p.direction === 'BUY' ? '🟢' : '🔴'} ${
              getPocketOtcInstrument(p.asset)?.label.replace(' OTC', '') ?? p.asset
            } (${p.activeScore}/9)`,
            callback_data: `otc:ana:${pIdx >= 0 ? pIdx : 0}:${tf}`,
          };
        });

      const baseKb = buildOtcAnalysisKeyboard(
        safeIdx,
        winner.asset,
        tf,
        st.watch.enabled && st.watch.symbol === winner.asset && st.watch.timeframe === tf
      );
      if (altBtns.length > 0) {
        baseKb.inline_keyboard.unshift(altBtns);
      }

      await sendOrEdit(chatId, messageId, body, baseKb);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Не удалось подобрать OTC-сделку';
      const menu = buildOtcMenuView(chatId);
      await sendOrEdit(chatId, undefined, `⚠️ ${escapeTgHtml(msg)}`, menu.reply_markup);
    }
  };

  const handleOtcChartSnapshot = async (chatId: string, idx: number, tf: Timeframe) => {
    const inst = POCKET_OTC_INSTRUMENTS[idx];
    if (!inst) return;
    const st = getTgChatState(chatId);
    try {
      const { enriched, formatted, po } = await analyzeOtcPairForOutput(
        chatId,
        inst.symbol,
        tf,
        st.input.stopLossPct / 100,
        st.input.takeProfitPct / 100
      );
      const dir: 'BUY' | 'SELL' = formatted.verdict === 'DOWN' ? 'SELL' : 'BUY';
      const png = renderTradeChartPng({
        symbol: inst.symbol,
        timeframe: tf,
        candles: enriched,
        mode: 'SIGNAL',
        direction: dir,
        entryPrice: po.livePrice,
        slPrice: formatted.slPrice,
        tpPrice: formatted.tpPrice,
        scoreLabel: `OTC ${formatted.activeScore}/9`,
      });
      const caption =
        `📸 <b>${escapeTgHtml(inst.label)} (${escapeTgHtml(tf)})</b> · Цена: <code>${po.livePrice.toFixed(
          inst.priceDecimals
        )}</code>\n` +
        `${
          formatted.verdict === 'UP'
            ? '🟢 Сигнал: ВВЕРХ (CALL)'
            : formatted.verdict === 'DOWN'
            ? '🔴 Сигнал: ВНИЗ (PUT)'
            : '⚪ Боковик'
        } · Экспирация: ${escapeTgHtml(getBinaryExpiryHint(tf))}\n` +
        `📐 EMA9 / EMA21 / RSI(14): ${
          formatted.indicators.rsi14 !== null ? formatted.indicators.rsi14.toFixed(1) : '—'
        }`;
      await tgSendPhoto(
        token,
        chatId,
        png,
        caption,
        buildOtcAnalysisKeyboard(
          idx,
          inst.symbol,
          tf,
          st.watch.enabled && st.watch.symbol === inst.symbol && st.watch.timeframe === tf
        )
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Не удалось построить OTC-график';
      await sendOrEdit(chatId, undefined, `⚠️ ${escapeTgHtml(msg)}`);
    }
  };

  const processUpdate = async (upd: {
    update_id: number;
    message?: { chat: { id: number }; message_id?: number; text?: string };
    callback_query?: {
      id: string;
      from?: { id: number };
      data?: string;
      message?: { chat: { id: number }; message_id: number };
    };
  }) => {
    if (upd.message?.text) {
      const chatId = String(upd.message.chat.id);
      const rawText = upd.message.text.trim();
      const lower = rawText.toLowerCase();

      if (lower === '/start' || lower === '/menu' || lower === 'меню' || lower === 'старт') {
        getTgChatState(chatId).awaitingInput = null;
        await tgApiCall(token, 'sendMessage', {
          chat_id: chatId,
          text:
            `<b>Sober Trade · Аналитика Binance, Bybit, Yahoo Finance и Pocket Option OTC</b>\n\n` +
            `Выберите категорию активов, откройте <b>⚡ OTC Трейдинг</b> (через SSID Pocket Option), включите <b>📡 Рассылку</b>, проверьте стратегию на истории за <b>🧪 3–6 мес</b> или рассчитайте депозит от <b>$${MIN_BALANCE_USD}</b>.\n\n` +
            `<i>Команды: /otc (OTC Pocket Option), /calc (баланс), /backtest или /bt BTC (тест 3–6 мес), /settings, /ideal, /best, либо BTC 1m, EURUSD OTC 1m.</i>`,
          parse_mode: 'HTML',
          reply_markup: buildMainMenuKeyboard(),
        });
        return;
      }

      if (lower.startsWith('/calc')) {
        const st = getTgChatState(chatId);
        st.awaitingInput = null;
        const parts = rawText
          .split(/\s+/)
          .slice(1)
          .map((n) => Number(n.replace(/[$,]/g, (m) => (m === ',' ? '.' : ''))));
        if (parts.length > 0 && Number.isFinite(parts[0])) {
          if (parts[0] < MIN_BALANCE_USD) {
            await tgApiCall(token, 'sendMessage', {
              chat_id: chatId,
              text: `⚠️ Минимальный баланс для расчёта — <b>$${MIN_BALANCE_USD}</b>.\nПример: <code>/calc 10</code> или <code>/calc 150 60 3 2 2 4</code>`,
              parse_mode: 'HTML',
            });
            return;
          }
          st.input.balance = clamp(parts[0], MIN_BALANCE_USD, 10_000_000);
        }
        if (Number.isFinite(parts[1])) st.input.workingSharePct = clamp(parts[1], 20, 100);
        if (Number.isFinite(parts[2])) st.input.maxTrades = Math.round(clamp(parts[2], 1, 10));
        if (Number.isFinite(parts[3])) st.input.riskPct = clamp(parts[3], 0.2, 20);
        if (Number.isFinite(parts[4])) st.input.stopLossPct = clamp(parts[4], 0.5, 25);
        if (Number.isFinite(parts[5])) st.input.takeProfitPct = clamp(parts[5], 0.5, 50);
        scheduleSaveTgChatStates();

        const calcView = buildCalcReply(chatId);
        await tgApiCall(token, 'sendMessage', {
          chat_id: chatId,
          text: calcView.text,
          parse_mode: 'HTML',
          reply_markup: calcView.reply_markup,
        });
        return;
      }

      if (lower.startsWith('/backtest') || lower.startsWith('/bt') || lower === 'тест') {
        const st = getTgChatState(chatId);
        st.awaitingInput = null;
        const argText = rawText.replace(/^\/?(backtest|bt|тест)\s*/i, '').trim();
        if (argText) {
          const parsed = parseQuickPairCommand(argText);
          if (parsed) {
            st.backtest.symbol = parsed.symbol;
            if (parsed.tf !== '1m' && parsed.tf !== '5m') st.backtest.timeframe = parsed.tf;
          }
          if (/\b6m\b|6\s*мес/i.test(argText)) st.backtest.months = 6;
          if (/\b3m\b|3\s*мес/i.test(argText)) st.backtest.months = 3;
          scheduleSaveTgChatStates();
        }
        await handleBacktestRequest(chatId, undefined, 'run');
        return;
      }

      if (lower === '/trades' || lower === 'сделки') {
        const view = buildTrackedTradesView(chatId);
        await tgApiCall(token, 'sendMessage', {
          chat_id: chatId,
          text: view.text,
          parse_mode: 'HTML',
          reply_markup: view.reply_markup,
        });
        return;
      }

      const stForInput = getTgChatState(chatId);
      const directSsid =
        stForInput.awaitingInput === 'pocket_ssid' ||
        (rawText.includes('"session"') && parsePocketSsid(rawText) !== null);
      if (directSsid) {
        // Delete user's token message immediately from chat history when permitted
        if (upd.message.message_id) {
          tgApiCall(token, 'deleteMessage', {
            chat_id: chatId,
            message_id: upd.message.message_id,
          }).catch(() => {});
        }
        if (lower === 'отмена' || lower === 'cancel') {
          stForInput.awaitingInput = null;
          const menu = buildOtcMenuView(chatId);
          await tgApiCall(token, 'sendMessage', {
            chat_id: chatId,
            text: menu.text,
            parse_mode: 'HTML',
            reply_markup: menu.reply_markup,
          });
          return;
        }
        const parsedSsid = parsePocketSsid(rawText);
        if (!parsedSsid) {
          await tgApiCall(token, 'sendMessage', {
            chat_id: chatId,
            text:
              `⚠️ Неверный формат SSID.\n` +
              `Скопируйте целиком строку из вкладки WS браузера вида:\n` +
              `<code>42["auth",{"session":"...","isDemo":1,"uid":...,"platform":2}]</code>\n\n` +
              `<i>Для отмены напишите «отмена».</i>`,
            parse_mode: 'HTML',
          });
          return;
        }
        try {
          const info = await verifyPocketSsidConnection(rawText);
          disconnectPocketSession(stForInput.pocketOptionSsid);
          stForInput.pocketOptionSsid = parsedSsid.authFrame;
          stForInput.awaitingInput = null;
          scheduleSaveTgChatStates();
          const menu = buildOtcMenuView(chatId, info);
          await tgApiCall(token, 'sendMessage', {
            chat_id: chatId,
            text: `✅ <b>Pocket Option подключён!</b>\n\n${menu.text}`,
            parse_mode: 'HTML',
            reply_markup: menu.reply_markup,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Не удалось подключиться по этому SSID';
          await tgApiCall(token, 'sendMessage', {
            chat_id: chatId,
            text: `⚠️ ${escapeTgHtml(msg)}\n\n<i>Попробуйте вставить свежий SSID или напишите «отмена».</i>`,
            parse_mode: 'HTML',
          });
        }
        return;
      }

      if (stForInput.awaitingInput === 'calc_balance') {
        if (lower === 'отмена' || lower === 'cancel') {
          stForInput.awaitingInput = null;
          const calcView = buildCalcReply(chatId);
          await tgApiCall(token, 'sendMessage', {
            chat_id: chatId,
            text: calcView.text,
            parse_mode: 'HTML',
            reply_markup: calcView.reply_markup,
          });
          return;
        }
        const cleanedNum = Number(rawText.replace(/[$€₽\s]/g, '').replace(',', '.'));
        if (!Number.isFinite(cleanedNum) || cleanedNum < MIN_BALANCE_USD) {
          await tgApiCall(token, 'sendMessage', {
            chat_id: chatId,
            text:
              `⚠️ Введите корректную сумму от <b>$${MIN_BALANCE_USD}</b> и выше (например: <code>15</code>, <code>75.5</code> или <code>250</code>).\n` +
              `<i>Для отмены напишите «отмена».</i>`,
            parse_mode: 'HTML',
          });
          return;
        }
        stForInput.input.balance = clamp(cleanedNum, MIN_BALANCE_USD, 10_000_000);
        stForInput.awaitingInput = null;
        scheduleSaveTgChatStates();
        const calcView = buildCalcReply(chatId);
        await tgApiCall(token, 'sendMessage', {
          chat_id: chatId,
          text: `✅ Установлен баланс <b>$${stForInput.input.balance.toFixed(2)}</b>\n\n${calcView.text}`,
          parse_mode: 'HTML',
          reply_markup: calcView.reply_markup,
        });
        return;
      }

      if (lower === '/otc' || lower === 'otc' || lower === 'отс') {
        const menu = buildOtcMenuView(chatId);
        await tgApiCall(token, 'sendMessage', {
          chat_id: chatId,
          text: menu.text,
          parse_mode: 'HTML',
          reply_markup: menu.reply_markup,
        });
        return;
      }

      if (lower === '/best' || lower === 'автовыбор' || lower === 'лучшая') {
        await handleBestSetupRequest(chatId, undefined);
        return;
      }

      if (lower === '/settings' || lower === 'настройки') {
        const view = buildSettingsView(chatId);
        await tgApiCall(token, 'sendMessage', {
          chat_id: chatId,
          text: view.text,
          parse_mode: 'HTML',
          reply_markup: view.reply_markup,
        });
        return;
      }

      if (lower === '/ideal' || lower === 'рассылка' || lower === 'идеальные') {
        const view = buildIdealBroadcastView(chatId);
        await tgApiCall(token, 'sendMessage', {
          chat_id: chatId,
          text: view.text,
          parse_mode: 'HTML',
          reply_markup: view.reply_markup,
        });
        return;
      }

      if (lower === '/pairs' || lower === 'пары') {
        const view = buildIdealPairsOverviewView(chatId);
        await tgApiCall(token, 'sendMessage', {
          chat_id: chatId,
          text: view.text,
          parse_mode: 'HTML',
          reply_markup: view.reply_markup,
        });
        return;
      }

      if (lower === '/stop' || lower === 'стоп') {
        const st = getTgChatState(chatId);
        st.watch.enabled = false;
        st.idealBroadcast.enabled = false;
        scheduleSaveTgChatStates();
        await tgApiCall(token, 'sendMessage', {
          chat_id: chatId,
          text: '🔕 Автопрогнозы и рассылка идеальных сделок остановлены.',
          reply_markup: buildMainMenuKeyboard(),
        });
        return;
      }

      if (lower.startsWith('/auto')) {
        const argText = rawText.slice(5).trim();
        const parsed = argText ? parseQuickPairCommand(argText) : null;
        const st = getTgChatState(chatId);
        const targetSym = parsed?.symbol ?? st.watch.symbol;
        const targetTf = parsed?.tf ?? st.watch.timeframe;
        st.watch = {
          enabled: true,
          symbol: targetSym,
          timeframe: targetTf,
          lastNotifiedTargetTs: 0,
        };
        scheduleSaveTgChatStates();
        const isMinuteAligned = MINUTE_ALIGNED_TFS.has(targetTf);
        await tgApiCall(token, 'sendMessage', {
          chat_id: chatId,
          text:
            `🔔 <b>Автопрогноз заранее включён</b>\n\n` +
            `Актив: <b>${escapeTgHtml(targetSym)}</b> (${escapeTgHtml(targetTf)})\n` +
            (isMinuteAligned
              ? `Бот будет присылать сигнал за ~15 секунд до ближайшей минуты входа (и перед каждой следующей минутой).\n\n<i>Остановить: /stop</i>`
              : `Бот будет сам присылать сигнал за ~25 секунд до открытия каждой новой свечи.\n\n<i>Остановить: /stop</i>`),
          parse_mode: 'HTML',
          reply_markup: buildAnalysisInlineKeyboard(targetSym, targetTf, true),
        });
        return;
      }

      const quickOtc = parseQuickOtcCommand(rawText);
      if (quickOtc) {
        await handleOtcAnalysisRequest(chatId, undefined, quickOtc.idx, quickOtc.tf);
        return;
      }

      const quick = parseQuickPairCommand(rawText);
      if (quick) {
        await handleAnalysisRequest(chatId, undefined, quick.symbol, quick.tf);
        return;
      }
    }

    if (upd.callback_query) {
      const cb = upd.callback_query;
      const data = cb.data ?? '';
      tgPollerDiag.callbacksCount += 1;
      tgPollerDiag.lastCallbackAt = formatTimestamp();
      tgPollerDiag.lastCallbackData = data;
      const chatId = cb.message
        ? String(cb.message.chat.id)
        : cb.from?.id
        ? String(cb.from.id)
        : '';
      const messageId = cb.message?.message_id;

      // Immediately acknowledge button press in Telegram so UI never spins
      const toastText = data.startsWith('ana:')
        ? `Загружаю свечи ${data.split(':')[1]} (${data.split(':')[2]})...`
        : data === 'otc:best'
        ? 'Сканирую OTC-пары Pocket Option...'
        : data.startsWith('otc:ana:')
        ? 'Загружаю OTC-график Pocket Option...'
        : data.startsWith('otc:pic:')
        ? 'Рисую OTC-скриншот EMA/RSI...'
        : data === 'otc:verify'
        ? 'Проверяю подключение к Pocket Option...'
        : data === 'menu:best' || data === 'idl:now' || data.startsWith('best:cat:')
        ? 'Ищу идеальную сделку...'
        : data.startsWith('chart:')
        ? 'Рисую график с EMA/RSI...'
        : data.startsWith('topen:')
        ? 'Фиксирую вход и делаю скриншот...'
        : data.startsWith('tclose:')
        ? 'Закрываю сделку и делаю скриншот выхода...'
        : data === 'menu:bt' || data.startsWith('bt:')
        ? 'Прогоняю историю за 3–6 мес...'
        : data.startsWith('watch:on:') || data.startsWith('otc:w:')
        ? 'Автопрогноз до ближайшей минуты входа включён!'
        : data === 'watch:off'
        ? 'Автопрогноз остановлен'
        : undefined;
      tgApiCall(token, 'answerCallbackQuery', {
        callback_query_id: cb.id,
        ...(toastText ? { text: toastText } : {}),
      }).catch(() => {});

      if (!chatId || !data) return;

      if (data === 'menu:home') {
        getTgChatState(chatId).awaitingInput = null;
        await sendOrEdit(
          chatId,
          messageId,
          `<b>Sober Trade · Главное меню</b>\n\nВыберите категорию активов, запустите поиск, тест на истории 3–6 мес или откройте ⚙️ Настройки.`,
          buildMainMenuKeyboard()
        );
      } else if (data === 'menu:best') {
        await handleBestSetupRequest(chatId, messageId);
      } else if (data.startsWith('best:cat:')) {
        const scopeRaw = data.slice(9);
        if (isValidBestScope(scopeRaw)) {
          const st = getTgChatState(chatId);
          st.bestScope = scopeRaw;
          scheduleSaveTgChatStates();
          await handleBestSetupRequest(chatId, messageId, undefined, scopeRaw);
        }
      } else if (data === 'menu:settings') {
        const view = buildSettingsView(chatId);
        await sendOrEdit(chatId, messageId, view.text, view.reply_markup);
      } else if (data === 'set:chart:tog') {
        const st = getTgChatState(chatId);
        st.sendChartScreenshots = !st.sendChartScreenshots;
        scheduleSaveTgChatStates();
        const view = buildSettingsView(chatId);
        await sendOrEdit(chatId, messageId, view.text, view.reply_markup);
      } else if (data.startsWith('set:scope:')) {
        const scopeRaw = data.slice(10);
        if (isValidBestScope(scopeRaw)) {
          const st = getTgChatState(chatId);
          st.bestScope = scopeRaw;
          scheduleSaveTgChatStates();
          const view = buildSettingsView(chatId);
          await sendOrEdit(chatId, messageId, view.text, view.reply_markup);
        }
      } else if (data.startsWith('set:tf:')) {
        const tf = data.slice(7) as Timeframe;
        if (ALLOWED_TIMEFRAMES.has(tf)) {
          const st = getTgChatState(chatId);
          st.idealBroadcast.timeframe = tf;
          st.idealBroadcast.lastScanKey = 0;
          st.idealBroadcast.lastSentBySymbol = {};
          scheduleSaveTgChatStates();
          const view = buildSettingsView(chatId);
          await sendOrEdit(chatId, messageId, view.text, view.reply_markup);
        }
      } else if (data.startsWith('set:net:')) {
        const net = data.slice(8) as FeedSource;
        if (net === 'spot' || net === 'bybit' || net === 'testnet') {
          const st = getTgChatState(chatId);
          st.network = net;
          scheduleSaveTgChatStates();
          const view = buildSettingsView(chatId);
          await sendOrEdit(chatId, messageId, view.text, view.reply_markup);
        }
      } else if (data.startsWith('set:min:')) {
        const lvl = Number(data.slice(8));
        if (lvl === 4 || lvl === 5 || lvl === 6) {
          const st = getTgChatState(chatId);
          st.idealBroadcast.minScore = lvl;
          scheduleSaveTgChatStates();
          const view = buildSettingsView(chatId);
          await sendOrEdit(chatId, messageId, view.text, view.reply_markup);
        }
      } else if (data === 'menu:trades') {
        const view = buildTrackedTradesView(chatId);
        await sendOrEdit(chatId, messageId, view.text, view.reply_markup);
      } else if (data.startsWith('chart:')) {
        const [, symbol, tfRaw] = data.split(':');
        const tf = tfRaw as Timeframe;
        if (INSTRUMENT_MAP.has(symbol) && ALLOWED_TIMEFRAMES.has(tf)) {
          await handleSendChartSnapshot(chatId, symbol, tf);
        }
      } else if (data.startsWith('topen:')) {
        const [, symbol, tfRaw, dirRaw] = data.split(':');
        const tf = tfRaw as Timeframe;
        if (
          INSTRUMENT_MAP.has(symbol) &&
          ALLOWED_TIMEFRAMES.has(tf) &&
          (dirRaw === 'BUY' || dirRaw === 'SELL')
        ) {
          await handleOpenTrackedTrade(chatId, symbol, tf, dirRaw);
        }
      } else if (data.startsWith('tclose:')) {
        const tradeId = data.slice(7);
        await handleCloseTrackedTrade(chatId, tradeId, undefined, '🔒 Закрыто вручную');
      } else if (data === 'menu:bt' || data === 'bt:run') {
        await handleBacktestRequest(chatId, messageId, 'run');
      } else if (data === 'bt:cmp') {
        await handleBacktestRequest(chatId, messageId, 'cmp');
      } else if (data === 'bt:pic') {
        await handleBacktestRequest(chatId, messageId, 'pic');
      } else if (data === 'bt:m:3' || data === 'bt:m:6') {
        const st = getTgChatState(chatId);
        st.backtest.months = data === 'bt:m:6' ? 6 : 3;
        scheduleSaveTgChatStates();
        await handleBacktestRequest(chatId, messageId, 'run');
      } else if (data.startsWith('bt:tf:')) {
        const tf = data.slice(6) as Timeframe;
        if (ALLOWED_TIMEFRAMES.has(tf)) {
          const st = getTgChatState(chatId);
          st.backtest.timeframe = tf;
          scheduleSaveTgChatStates();
          await handleBacktestRequest(chatId, messageId, 'run');
        }
      } else if (data.startsWith('bt:min:')) {
        const lvl = Number(data.slice(7));
        if (lvl === 4 || lvl === 5 || lvl === 6) {
          const st = getTgChatState(chatId);
          st.backtest.minScore = lvl;
          scheduleSaveTgChatStates();
          await handleBacktestRequest(chatId, messageId, 'run');
        }
      } else if (data.startsWith('bt:ind:')) {
        const presetId = data.slice(7) as BacktestIndicatorPresetId;
        if (presetId === 'std' || presetId === 'fast' || presetId === 'slow') {
          const st = getTgChatState(chatId);
          st.backtest.indicatorPreset = presetId;
          scheduleSaveTgChatStates();
          await handleBacktestRequest(chatId, messageId, 'run');
        }
      } else if (data.startsWith('bt:rr:')) {
        const [, , slRaw, tpRaw] = data.split(':');
        const sl = Number(slRaw);
        const tp = Number(tpRaw);
        if (Number.isFinite(sl) && Number.isFinite(tp) && sl > 0 && tp > 0) {
          const st = getTgChatState(chatId);
          st.input.stopLossPct = sl;
          st.input.takeProfitPct = tp;
          scheduleSaveTgChatStates();
          await handleBacktestRequest(chatId, messageId, 'run');
        }
      } else if (data.startsWith('bt:sym:')) {
        const sym = data.slice(7);
        if (INSTRUMENT_MAP.has(sym)) {
          const st = getTgChatState(chatId);
          st.backtest.symbol = sym;
          scheduleSaveTgChatStates();
          await handleBacktestRequest(chatId, messageId, 'run');
        }
      } else if (data === 'menu:ideal') {
        const view = buildIdealBroadcastView(chatId);
        await sendOrEdit(chatId, messageId, view.text, view.reply_markup);
      } else if (data === 'idl:tog') {
        const st = getTgChatState(chatId);
        if (!st.idealBroadcast.enabled && st.idealBroadcast.symbols.length === 0) {
          const pView = buildIdealPairsOverviewView(chatId);
          await sendOrEdit(
            chatId,
            messageId,
            `⚠️ <b>Сначала выберите хотя бы 1 пару для рассылки</b>\n\n${pView.text}`,
            pView.reply_markup
          );
          return;
        }
        st.idealBroadcast.enabled = !st.idealBroadcast.enabled;
        st.idealBroadcast.lastScanKey = 0;
        scheduleSaveTgChatStates();
        const view = buildIdealBroadcastView(chatId);
        await sendOrEdit(chatId, messageId, view.text, view.reply_markup);
        if (st.idealBroadcast.enabled) {
          runIdealBroadcastScan(chatId, { forceNow: false }).catch(() => {});
        }
      } else if (data === 'idl:now') {
        await runIdealBroadcastScan(chatId, { forceNow: true, messageId });
      } else if (data.startsWith('idl:tf:')) {
        const tf = data.slice(7) as Timeframe;
        if (ALLOWED_TIMEFRAMES.has(tf)) {
          const st = getTgChatState(chatId);
          st.idealBroadcast.timeframe = tf;
          st.idealBroadcast.lastScanKey = 0;
          st.idealBroadcast.lastSentBySymbol = {};
          scheduleSaveTgChatStates();
          const view = buildIdealBroadcastView(chatId);
          await sendOrEdit(chatId, messageId, view.text, view.reply_markup);
        }
      } else if (data.startsWith('idl:min:')) {
        const lvl = Number(data.slice(8));
        if (lvl === 4 || lvl === 5 || lvl === 6) {
          const st = getTgChatState(chatId);
          st.idealBroadcast.minScore = lvl;
          scheduleSaveTgChatStates();
          const view = buildIdealBroadcastView(chatId);
          await sendOrEdit(chatId, messageId, view.text, view.reply_markup);
        }
      } else if (data === 'idl:pairs') {
        const view = buildIdealPairsOverviewView(chatId);
        await sendOrEdit(chatId, messageId, view.text, view.reply_markup);
      } else if (data === 'idl:all') {
        const st = getTgChatState(chatId);
        st.idealBroadcast.symbols = [...ALL_MARKET_SYMBOLS];
        scheduleSaveTgChatStates();
        const view = buildIdealPairsOverviewView(chatId);
        await sendOrEdit(chatId, messageId, view.text, view.reply_markup);
      } else if (data === 'idl:clear') {
        const st = getTgChatState(chatId);
        st.idealBroadcast.symbols = [];
        st.idealBroadcast.enabled = false;
        scheduleSaveTgChatStates();
        const view = buildIdealPairsOverviewView(chatId);
        await sendOrEdit(chatId, messageId, view.text, view.reply_markup);
      } else if (data.startsWith('idl:cat:')) {
        const cat = data.slice(8) as MarketCategory;
        if (cat === 'crypto' || cat === 'fx' || cat === 'commodities' || cat === 'stocks') {
          const view = buildIdealCategoryPairsView(chatId, cat);
          await sendOrEdit(chatId, messageId, view.text, view.reply_markup);
        }
      } else if (data.startsWith('idl:caton:')) {
        const cat = data.slice(10) as MarketCategory;
        if (cat === 'crypto' || cat === 'fx' || cat === 'commodities' || cat === 'stocks') {
          const st = getTgChatState(chatId);
          const set = new Set(st.idealBroadcast.symbols);
          for (const item of getInstrumentsByCategory(cat)) {
            set.add(item.symbol);
          }
          st.idealBroadcast.symbols = Array.from(set);
          scheduleSaveTgChatStates();
          const view = buildIdealCategoryPairsView(chatId, cat);
          await sendOrEdit(chatId, messageId, view.text, view.reply_markup);
        }
      } else if (data.startsWith('idl:catoff:')) {
        const cat = data.slice(11) as MarketCategory;
        if (cat === 'crypto' || cat === 'fx' || cat === 'commodities' || cat === 'stocks') {
          const st = getTgChatState(chatId);
          const removeSet = new Set(getInstrumentsByCategory(cat).map((i) => i.symbol));
          st.idealBroadcast.symbols = st.idealBroadcast.symbols.filter((s) => !removeSet.has(s));
          if (st.idealBroadcast.symbols.length === 0) {
            st.idealBroadcast.enabled = false;
          }
          scheduleSaveTgChatStates();
          const view = buildIdealCategoryPairsView(chatId, cat);
          await sendOrEdit(chatId, messageId, view.text, view.reply_markup);
        }
      } else if (data.startsWith('idl:p:')) {
        const idx = Number(data.slice(6));
        const inst = Number.isInteger(idx) ? MARKET_INSTRUMENTS[idx] : undefined;
        if (inst) {
          const st = getTgChatState(chatId);
          const set = new Set(st.idealBroadcast.symbols);
          if (set.has(inst.symbol)) {
            set.delete(inst.symbol);
          } else {
            set.add(inst.symbol);
          }
          st.idealBroadcast.symbols = Array.from(set);
          if (st.idealBroadcast.symbols.length === 0) {
            st.idealBroadcast.enabled = false;
          }
          scheduleSaveTgChatStates();
          const view = buildIdealCategoryPairsView(chatId, inst.category);
          await sendOrEdit(chatId, messageId, view.text, view.reply_markup);
        }
      } else if (data === 'menu:pairs') {
        await sendOrEdit(
          chatId,
          messageId,
          `<b>📊 Выберите категорию активов</b>\n\nДоступны криптовалюты (Binance/Bybit), валютные пары, металлы, сырьё и акции:`,
          buildPairsKeyboard()
        );
      } else if (data.startsWith('cat:')) {
        const cat = data.slice(4) as MarketCategory;
        if (cat === 'crypto' || cat === 'fx' || cat === 'commodities' || cat === 'stocks') {
          const catTitle =
            cat === 'crypto'
              ? '🪙 Криптовалюты'
              : cat === 'fx'
              ? '💱 Валютные пары (Forex)'
              : cat === 'commodities'
              ? '🛢️ Металлы и сырьё'
              : '📈 Акции и ETF США (Bybit)';
          await sendOrEdit(
            chatId,
            messageId,
            `<b>${catTitle}</b>\n\nВыберите инструмент для анализа:`,
            buildCategoryKeyboard(cat)
          );
        }
      } else if (data === 'menu:calc') {
        getTgChatState(chatId).awaitingInput = null;
        const calcView = buildCalcReply(chatId);
        await sendOrEdit(chatId, messageId, calcView.text, calcView.reply_markup);
      } else if (data === 'calc_custom') {
        const st = getTgChatState(chatId);
        st.awaitingInput = 'calc_balance';
        await sendOrEdit(
          chatId,
          messageId,
          `✏️ <b>Введите сумму вашего баланса в долларах</b>\n\nМинимальная сумма: <b>$${MIN_BALANCE_USD}</b> (например, напишите <code>15</code>, <code>50</code> или <code>250</code>).\n<i>Для отмены напишите «отмена».</i>`,
          {
            inline_keyboard: [[{ text: '⬅️ Назад в калькулятор', callback_data: 'menu:calc' }]],
          }
        );
      } else if (data.startsWith('calc_bal:')) {
        const bal = Number(data.split(':')[1]);
        if (Number.isFinite(bal) && bal >= MIN_BALANCE_USD) {
          const st = getTgChatState(chatId);
          st.input.balance = bal;
          st.awaitingInput = null;
          scheduleSaveTgChatStates();
        }
        const calcView = buildCalcReply(chatId);
        await sendOrEdit(chatId, messageId, calcView.text, calcView.reply_markup);
      } else if (data.startsWith('calc_share:')) {
        const share = Number(data.split(':')[1]);
        if (Number.isFinite(share)) {
          getTgChatState(chatId).input.workingSharePct = clamp(share, 20, 100);
          scheduleSaveTgChatStates();
        }
        const calcView = buildCalcReply(chatId);
        await sendOrEdit(chatId, messageId, calcView.text, calcView.reply_markup);
      } else if (data.startsWith('calc_slots:')) {
        const slots = Number(data.split(':')[1]);
        if (Number.isFinite(slots)) {
          getTgChatState(chatId).input.maxTrades = Math.round(clamp(slots, 1, 10));
          scheduleSaveTgChatStates();
        }
        const calcView = buildCalcReply(chatId);
        await sendOrEdit(chatId, messageId, calcView.text, calcView.reply_markup);
      } else if (data.startsWith('calc_risk:')) {
        const risk = Number(data.split(':')[1]);
        if (Number.isFinite(risk)) {
          getTgChatState(chatId).input.riskPct = clamp(risk, 0.2, 20);
          scheduleSaveTgChatStates();
        }
        const calcView = buildCalcReply(chatId);
        await sendOrEdit(chatId, messageId, calcView.text, calcView.reply_markup);
      } else if (data.startsWith('pair:')) {
        const symbol = data.slice(5);
        if (INSTRUMENT_MAP.has(symbol)) {
          await sendOrEdit(
            chatId,
            messageId,
            `<b>⏱️ Выберите таймфрейм для ${escapeTgHtml(symbol)}</b>`,
            buildTimeframesKeyboard(symbol)
          );
        }
      } else if (data.startsWith('ana:')) {
        const [, symbol, tfRaw] = data.split(':');
        const tf = tfRaw as Timeframe;
        if (INSTRUMENT_MAP.has(symbol) && ALLOWED_TIMEFRAMES.has(tf)) {
          await handleAnalysisRequest(chatId, messageId, symbol, tf);
        }
      } else if (data.startsWith('watch:on:')) {
        const [, , symbol, tfRaw] = data.split(':');
        const tf = tfRaw as Timeframe;
        if (INSTRUMENT_MAP.has(symbol) && ALLOWED_TIMEFRAMES.has(tf)) {
          const st = getTgChatState(chatId);
          st.watch = {
            enabled: true,
            symbol,
            timeframe: tf,
            lastNotifiedTargetTs: 0,
          };
          scheduleSaveTgChatStates();
          await handleAnalysisRequest(chatId, messageId, symbol, tf);
        }
      } else if (data === 'menu:otc') {
        getTgChatState(chatId).awaitingInput = null;
        const menu = buildOtcMenuView(chatId);
        await sendOrEdit(chatId, messageId, menu.text, menu.reply_markup);
      } else if (data === 'otc:connect') {
        const st = getTgChatState(chatId);
        st.awaitingInput = 'pocket_ssid';
        await sendOrEdit(
          chatId,
          messageId,
          `🔑 <b>Подключение Pocket Option (SSID)</b>\n\n` +
            `Отправьте следующим сообщением строку авторизации из DevTools (<b>F12 → Network → WS → Messages</b>) вида:\n` +
            `<code>42["auth",{"session":"...","isDemo":1,"uid":...,"platform":2}]</code>\n\n` +
            `<i>Сообщение со строкой будет сразу удалено из чата, а сам токен хранится только для загрузки OTC-свечей.\nДля отмены напишите «отмена».</i>`,
          { inline_keyboard: [[{ text: '⬅️ Назад в OTC', callback_data: 'menu:otc' }]] }
        );
      } else if (data === 'otc:disconnect') {
        const st = getTgChatState(chatId);
        disconnectPocketSession(st.pocketOptionSsid);
        st.pocketOptionSsid = null;
        st.awaitingInput = null;
        if (getPocketOtcInstrument(st.watch.symbol)) {
          st.watch.enabled = false;
        }
        scheduleSaveTgChatStates();
        const menu = buildOtcMenuView(chatId);
        await sendOrEdit(chatId, messageId, `🗑 <b>SSID удалён.</b>\n\n${menu.text}`, menu.reply_markup);
      } else if (data === 'otc:verify') {
        const ssid = resolveChatPocketSsid(chatId);
        if (!ssid) {
          const menu = buildOtcMenuView(chatId);
          await sendOrEdit(chatId, messageId, menu.text, menu.reply_markup);
        } else {
          try {
            const info = await verifyPocketSsidConnection(ssid);
            const menu = buildOtcMenuView(chatId, info);
            await sendOrEdit(chatId, messageId, `✅ <b>Связь активна!</b>\n\n${menu.text}`, menu.reply_markup);
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Ошибка подключения';
            const menu = buildOtcMenuView(chatId);
            await sendOrEdit(chatId, messageId, `⚠️ ${escapeTgHtml(msg)}\n\n${menu.text}`, menu.reply_markup);
          }
        }
      } else if (data === 'otc:best') {
        await handleOtcBestRequest(chatId, messageId);
      } else if (data.startsWith('otc:tf:')) {
        const tf = data.slice(7) as Timeframe;
        if (ALLOWED_TIMEFRAMES.has(tf)) {
          getTgChatState(chatId).otcTimeframe = tf;
          scheduleSaveTgChatStates();
          const menu = buildOtcMenuView(chatId);
          await sendOrEdit(chatId, messageId, menu.text, menu.reply_markup);
        }
      } else if (data.startsWith('otc:cat:')) {
        const cat = data.slice(8) as OtcCategory;
        if (cat === 'otc_fx' || cat === 'otc_other') {
          const title =
            cat === 'otc_fx' ? '💱 Валютные пары OTC (Pocket Option)' : '🛢️ Сырьё, индексы и акции OTC';
          await sendOrEdit(
            chatId,
            messageId,
            `<b>${title}</b>\n\nВыберите OTC-актив:`,
            buildOtcCategoryKeyboard(cat)
          );
        }
      } else if (data.startsWith('otc:p:')) {
        const idx = Number(data.slice(6));
        const inst = Number.isInteger(idx) ? POCKET_OTC_INSTRUMENTS[idx] : undefined;
        if (inst) {
          await sendOrEdit(
            chatId,
            messageId,
            `<b>⏱️ Выберите таймфрейм для ${escapeTgHtml(inst.label)}</b>`,
            buildOtcTimeframesKeyboard(idx)
          );
        }
      } else if (data.startsWith('otc:ana:')) {
        const [, , idxRaw, tfRaw] = data.split(':');
        const idx = Number(idxRaw);
        const tf = tfRaw as Timeframe;
        if (Number.isInteger(idx) && POCKET_OTC_INSTRUMENTS[idx] && ALLOWED_TIMEFRAMES.has(tf)) {
          await handleOtcAnalysisRequest(chatId, messageId, idx, tf);
        }
      } else if (data.startsWith('otc:pic:')) {
        const [, , idxRaw, tfRaw] = data.split(':');
        const idx = Number(idxRaw);
        const tf = tfRaw as Timeframe;
        if (Number.isInteger(idx) && POCKET_OTC_INSTRUMENTS[idx] && ALLOWED_TIMEFRAMES.has(tf)) {
          await handleOtcChartSnapshot(chatId, idx, tf);
        }
      } else if (data.startsWith('otc:w:')) {
        const [, , idxRaw, tfRaw] = data.split(':');
        const idx = Number(idxRaw);
        const tf = tfRaw as Timeframe;
        const inst = Number.isInteger(idx) ? POCKET_OTC_INSTRUMENTS[idx] : undefined;
        if (inst && ALLOWED_TIMEFRAMES.has(tf)) {
          const st = getTgChatState(chatId);
          st.watch = {
            enabled: true,
            symbol: inst.symbol,
            timeframe: tf,
            lastNotifiedTargetTs: 0,
          };
          scheduleSaveTgChatStates();
          await handleOtcAnalysisRequest(chatId, messageId, idx, tf);
        }
      } else if (data === 'watch:off') {
        const st = getTgChatState(chatId);
        const { symbol, timeframe } = st.watch;
        st.watch.enabled = false;
        scheduleSaveTgChatStates();
        const otcIdx = POCKET_OTC_INSTRUMENTS.findIndex((p) => p.symbol === symbol);
        if (otcIdx >= 0) {
          await handleOtcAnalysisRequest(chatId, messageId, otcIdx, timeframe);
        } else {
          await handleAnalysisRequest(chatId, messageId, symbol, timeframe);
        }
      }
    }
  };

  const activeTradeChecks = new Set<string>();

  watchInterval = setInterval(() => {
    if (stopped) return;
    const nowMs = Date.now();
    for (const [chatId, st] of tgChatStates.entries()) {
      if (st.watch.enabled) {
        const tf = st.watch.timeframe;
        const isMinuteAligned = MINUTE_ALIGNED_TFS.has(tf);
        const stepMs = isMinuteAligned ? 60_000 : TIMEFRAME_MS[tf];
        const currentStart = Math.floor(nowMs / stepMs) * stepMs;
        const nextStart = currentStart + stepMs;
        const msLeft = nextStart - nowMs;
        const leadMs = isMinuteAligned ? 16_000 : 28_000;

        if (msLeft <= leadMs && msLeft > 2_000 && st.watch.lastNotifiedTargetTs !== nextStart) {
          st.watch.lastNotifiedTargetTs = nextStart;
          (async () => {
            try {
              const otcIdx = POCKET_OTC_INSTRUMENTS.findIndex((p) => p.symbol === st.watch.symbol);
              const isOtc = otcIdx >= 0;
              const analysisResult = isOtc
                ? await analyzeOtcPairForOutput(
                    chatId,
                    st.watch.symbol,
                    tf,
                    st.input.stopLossPct / 100,
                    st.input.takeProfitPct / 100
                  )
                : await analyzePairForOutput(
                    st.watch.symbol,
                    tf,
                    st.network,
                    st.input.stopLossPct / 100,
                    st.input.takeProfitPct / 100
                  );
              const { formatted, market, enriched } = analysisResult;
              const secsLeft = Math.max(1, Math.ceil((nextStart - Date.now()) / 1000));
              const sourceNote = formatMarketOriginLabel(market.source);
              const alertHeader = isMinuteAligned
                ? `⏰ <b>ЗАРАНЕЕ ДО БЛИЖАЙШЕЙ МИНУТЫ (~${secsLeft} сек)</b>`
                : `⏰ <b>ЗАРАНЕЕ ДО ОТКРЫТИЯ СВЕЧИ (~${secsLeft} сек)</b>`;
              const alertText =
                `${alertHeader}\n\n` +
                `${formatted.telegramText}\n\n` +
                `<i>Источник: ${escapeTgHtml(sourceNote)} · Автопрогноз перед входом</i>`;
              const replyMarkup = isOtc
                ? buildOtcAnalysisKeyboard(otcIdx, st.watch.symbol, tf, true)
                : buildAnalysisInlineKeyboard(
                    st.watch.symbol,
                    tf,
                    true,
                    st.trackedTrades.find((t) => t.symbol === st.watch.symbol)
                  );
              await sendOrEdit(chatId, undefined, alertText, replyMarkup);
              if (st.sendChartScreenshots && formatted.verdict !== 'NEUTRAL') {
                const png = renderTradeChartPng({
                  symbol: st.watch.symbol,
                  timeframe: tf,
                  candles: enriched,
                  mode: 'SIGNAL',
                  direction: formatted.verdict === 'UP' ? 'BUY' : 'SELL',
                  entryPrice: market.livePrice,
                  slPrice: formatted.slPrice,
                  tpPrice: formatted.tpPrice,
                  scoreLabel: `SCORE ${formatted.activeScore}/9`,
                });
                await tgSendPhoto(
                  token,
                  chatId,
                  png,
                  `📸 <b>${escapeTgHtml(st.watch.symbol)} (${escapeTgHtml(tf)})</b> · ${
                    formatted.verdict === 'UP' ? '🟢 ВВЕРХ' : '🔴 ВНИЗ'
                  } (${formatted.activeScore}/9)`
                ).catch(() => {});
              }
            } catch (err) {
              console.error('Telegram pre-candle alert error:', err);
            }
          })();
        }
      }

      if (st.idealBroadcast.enabled && st.idealBroadcast.symbols.length > 0) {
        const ibTf = st.idealBroadcast.timeframe;
        const isMinAligned = MINUTE_ALIGNED_TFS.has(ibTf);
        const stepMs = isMinAligned ? 60_000 : 300_000;
        const currentBucket = Math.floor(nowMs / stepMs) * stepMs;
        const nextBucket = currentBucket + stepMs;
        const msLeft = nextBucket - nowMs;
        const leadMs = isMinAligned ? 16_000 : 24_000;

        if (msLeft <= leadMs && msLeft > 2_000 && st.idealBroadcast.lastScanKey !== nextBucket) {
          st.idealBroadcast.lastScanKey = nextBucket;
          runIdealBroadcastScan(chatId, { forceNow: false }).catch(() => {});
        }
      }

      if (st.trackedTrades.length > 0) {
        for (const tr of [...st.trackedTrades]) {
          if (nowMs - (tr.lastCheckedTs ?? 0) < 12_000) continue;
          if (activeTradeChecks.has(tr.id)) continue;
          tr.lastCheckedTs = nowMs;
          activeTradeChecks.add(tr.id);
          fetchMarketKlines(tr.symbol, tr.timeframe, st.network, 90)
            .then(async (mkt) => {
              const cp = mkt.livePrice;
              if (!Number.isFinite(cp) || cp <= 0) return;
              let hitReason: string | null = null;
              if (tr.direction === 'BUY') {
                if (cp <= tr.slPrice) hitReason = '🛑 Стоп-лосс (SL)';
                else if (cp >= tr.tpPrice) hitReason = '🎯 Тейк-профит (TP)';
              } else {
                if (cp >= tr.slPrice) hitReason = '🛑 Стоп-лосс (SL)';
                else if (cp <= tr.tpPrice) hitReason = '🎯 Тейк-профит (TP)';
              }
              if (hitReason) {
                await handleCloseTrackedTrade(chatId, tr.id, cp, hitReason);
              }
            })
            .catch(() => {})
            .finally(() => {
              activeTradeChecks.delete(tr.id);
            });
        }
      }
    }
  }, 3_000);

  const runLoop = async () => {
    try {
      const wh = await tgApiCall<{ url?: string }>(token, 'getWebhookInfo');
      tgPollerDiag.webhookUrl = wh.result?.url || '';
      await tgApiCall(token, 'deleteWebhook', { drop_pending_updates: false });
      await tgApiCall(token, 'setMyCommands', {
        commands: [
          { command: 'start', description: 'Главное меню Sober Trade' },
          { command: 'otc', description: 'OTC Трейдинг (Pocket Option)' },
          { command: 'best', description: 'Автовыбор лучшей сделки' },
          { command: 'calc', description: 'Калькулятор баланса ($10+)' },
          { command: 'backtest', description: 'Тест стратегии за 3–6 мес' },
          { command: 'ideal', description: 'Рассылка идеальных сигналов' },
          { command: 'trades', description: 'Активные сделки' },
          { command: 'settings', description: 'Настройки бота' },
        ],
      }).catch(() => {});
      console.log('Telegram bot polling started for Sober Trade');
    } catch {
      // Continue into polling loop
    }

    let backoffMs = 1500;
    let lastConflictLoggedAt = 0;
    while (!stopped) {
      activePollAbort = new AbortController();
      try {
        const res = await tgApiCall<
          Array<{
            update_id: number;
            message?: { chat: { id: number }; message_id?: number; text?: string };
            callback_query?: {
              id: string;
              from?: { id: number };
              data?: string;
              message?: { chat: { id: number }; message_id: number };
            };
          }>
        >(
          token,
          'getUpdates',
          { offset, timeout: 10, allowed_updates: ['message', 'callback_query'] },
          15_000,
          activePollAbort.signal
        );

        if (!res.ok || !Array.isArray(res.result)) {
          tgPollerDiag.lastErrorCode = res.error_code ?? null;
          tgPollerDiag.lastErrorDesc = res.description ?? 'Unknown Telegram error';
          if (res.error_code === 409) {
            tgPollerDiag.conflictCount += 1;
            if (Date.now() - lastConflictLoggedAt > 15_000) {
              console.warn('Telegram getUpdates 409 conflict (another instance polling)');
              lastConflictLoggedAt = Date.now();
            }
            await new Promise((r) => setTimeout(r, 700));
            continue;
          }
          console.error('Telegram getUpdates error:', res.error_code, res.description);
          await new Promise((r) => setTimeout(r, backoffMs));
          backoffMs = Math.min(15_000, backoffMs * 2);
          continue;
        }

        tgPollerDiag.lastPollOkAt = formatTimestamp();
        tgPollerDiag.lastErrorCode = null;
        tgPollerDiag.lastErrorDesc = null;
        backoffMs = 1500;

        // If a burst of callbacks queued up while container slept, keep only the latest click per message
        const latestCallbackIndexByMsg = new Map<string, number>();
        for (let i = 0; i < res.result.length; i++) {
          const upd = res.result[i];
          offset = Math.max(offset, upd.update_id + 1);
          tgPollerDiag.updatesCount += 1;
          if (upd.callback_query) {
            const cb = upd.callback_query;
            const cId = cb.message ? String(cb.message.chat.id) : String(cb.from?.id ?? '');
            const mId = cb.message?.message_id ?? 0;
            latestCallbackIndexByMsg.set(`${cId}:${mId}`, i);
          }
        }

        for (let i = 0; i < res.result.length; i++) {
          const upd = res.result[i];
          if (upd.callback_query) {
            const cb = upd.callback_query;
            const cId = cb.message ? String(cb.message.chat.id) : String(cb.from?.id ?? '');
            const mId = cb.message?.message_id ?? 0;
            const isLatestForMessage = latestCallbackIndexByMsg.get(`${cId}:${mId}`) === i;
            if (!isLatestForMessage) {
              tgApiCall(token, 'answerCallbackQuery', { callback_query_id: cb.id }).catch(() => {});
              continue;
            }
          }
          // Process each update concurrently so slow scans never block button taps
          processUpdate(upd).catch((err) => {
            console.error('Telegram processUpdate error:', err);
          });
        }
      } catch (err) {
        if (stopped) break;
        if (!(err instanceof Error && err.name === 'AbortError')) {
          console.error('Telegram polling network error:', err);
        }
        await new Promise((r) => setTimeout(r, backoffMs));
        backoffMs = Math.min(15_000, backoffMs * 2);
      }
    }
  };

  runLoop();
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '256kb' }));

  // Initial scan on boot (non-blocking, without spamming Telegram)
  bot.runScan(getDefaultUseTestnet(), false).catch(() => {});
  startTelegramBotPoller();

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'Sober Trade',
      otcSupported: true,
      instrumentsCount: ALL_MARKET_SYMBOLS.length,
      otcInstrumentsCount: POCKET_OTC_INSTRUMENTS.length,
    });
  });

  app.get('/api/telegram/diag', (_req, res) => {
    res.json({
      configured: bot.isTelegramConfigured(),
      ...tgPollerDiag,
    });
  });

  app.get('/api/bot/state', async (_req, res) => {
    try {
      if (bot.openPositions.size > 0) {
        const prices = new Map<string, number>();
        for (const sym of bot.openPositions.keys()) {
          const latest = await fetchLatestPrice(sym);
          prices.set(sym, latest.price);
        }
        await bot.checkPositions(prices);
      }
      res.json(bot.getState());
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Ошибка получения состояния бота',
      });
    }
  });

  app.post('/api/bot/scan', async (req, res) => {
    const rawNetwork = String(req.query.network ?? '');
    const useTestnet =
      rawNetwork === 'testnet'
        ? true
        : rawNetwork === 'spot'
        ? false
        : getDefaultUseTestnet();
    try {
      const state = await bot.runScan(useTestnet);
      res.json(state);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Не удалось выполнить скан Binance',
      });
    }
  });

  app.get('/api/candles', async (req, res) => {
    const rawSymbol = String(req.query.symbol ?? 'BTC/USDT');
    const rawTf = String(req.query.timeframe ?? '15m') as Timeframe;
    const rawNetwork = String(req.query.network ?? '');
    const feed: FeedSource =
      rawNetwork === 'bybit'
        ? 'bybit'
        : rawNetwork === 'testnet'
        ? 'testnet'
        : 'spot';

    if (!INSTRUMENT_MAP.has(rawSymbol)) {
      res.status(400).json({ error: 'Неподдерживаемый торговый инструмент' });
      return;
    }
    if (!ALLOWED_TIMEFRAMES.has(rawTf)) {
      res.status(400).json({ error: 'Неподдерживаемый таймфрейм' });
      return;
    }

    try {
      const { market, closedCandles, enriched, score, indicators, candleTiming } =
        await analyzePairForOutput(
          rawSymbol,
          rawTf,
          feed,
          bot.config.stopLossPct,
          bot.config.takeProfitPct
        );

      res.json({
        symbol: rawSymbol,
        timeframe: rawTf,
        network: feed,
        livePrice: market.livePrice,
        closedCandlesCount: closedCandles.length,
        candleTiming,
        candles: enriched,
        indicators,
        score,
        change24hPct: market.change24hPct,
        fetchedAt: market.fetchedAt,
        source: market.source,
      });
    } catch (err) {
      res.status(502).json({
        error:
          err instanceof Error
            ? err.message
            : 'Ошибка загрузки реальных свечей с биржевого API',
      });
    }
  });

  app.get('/api/market/best', async (req, res) => {
    const rawTf = String(req.query.timeframe ?? '15m') as Timeframe;
    const rawNetwork = String(req.query.network ?? '');
    const feed: FeedSource =
      rawNetwork === 'bybit'
        ? 'bybit'
        : rawNetwork === 'testnet'
        ? 'testnet'
        : 'spot';

    if (!ALLOWED_TIMEFRAMES.has(rawTf)) {
      res.status(400).json({ error: 'Неподдерживаемый таймфрейм' });
      return;
    }

    try {
      const { winner, topPicks, scannedCount } = await evaluateIdealMarketSetups(rawTf, feed);
      const bestPick = topPicks[0];
      const bestAnalysis = winner.analysis;

      res.json({
        best: {
          symbol: bestPick.symbol,
          timeframe: rawTf,
          network: feed,
          livePrice: bestAnalysis.market.livePrice,
          closedCandlesCount: bestAnalysis.closedCandles.length,
          candleTiming: bestAnalysis.candleTiming,
          candles: bestAnalysis.enriched,
          indicators: bestAnalysis.indicators,
          score: bestAnalysis.score,
          change24hPct: bestAnalysis.market.change24hPct,
          fetchedAt: bestAnalysis.market.fetchedAt,
          source: bestAnalysis.market.source,
        },
        topPicks,
        scannedCount,
      });
    } catch (err) {
      res.status(502).json({
        error:
          err instanceof Error
            ? err.message
            : 'Не удалось просканировать рынок для автовыбора сделки',
      });
    }
  });

  app.get('/api/backtest', async (req, res) => {
    const rawSymbol = String(req.query.symbol ?? 'BTC/USDT');
    const rawTf = String(req.query.timeframe ?? '1h') as Timeframe;
    const rawNetwork = String(req.query.network ?? '');
    const feed: FeedSource =
      rawNetwork === 'bybit'
        ? 'bybit'
        : rawNetwork === 'testnet'
        ? 'testnet'
        : 'spot';
    const months: 3 | 6 = Number(req.query.months) === 6 ? 6 : 3;
    const minScore = [4, 5, 6].includes(Number(req.query.minScore)) ? Number(req.query.minScore) : 5;
    const presetRaw = String(req.query.preset ?? 'std') as BacktestIndicatorPresetId;
    const indicatorPreset: BacktestIndicatorPresetId =
      presetRaw === 'fast' || presetRaw === 'slow' ? presetRaw : 'std';
    const balance = Math.max(MIN_BALANCE_USD, Number(req.query.balance) || 100);
    const stopLossPct = clamp(Number(req.query.sl) || 2, 0.5, 25);
    const takeProfitPct = clamp(Number(req.query.tp) || 4, 0.5, 50);

    if (!INSTRUMENT_MAP.has(rawSymbol)) {
      res.status(400).json({ error: 'Неподдерживаемый торговый инструмент' });
      return;
    }
    if (!ALLOWED_TIMEFRAMES.has(rawTf)) {
      res.status(400).json({ error: 'Неподдерживаемый таймфрейм' });
      return;
    }

    try {
      const hist = await fetchHistoricalKlines(rawSymbol, rawTf, feed, months);
      const effectiveTf: Timeframe = rawTf === '1m' || rawTf === '5m' ? '15m' : rawTf;
      const params = {
        symbol: rawSymbol,
        timeframe: effectiveTf,
        months,
        minScore,
        indicatorPreset,
        calcInput: {
          balance,
          workingSharePct: 60,
          maxTrades: 3,
          riskPct: 2,
          stopLossPct,
          takeProfitPct,
        },
      };
      const result = runHistoryBacktest(hist.candles, params);
      const presets = runPresetComparison(hist.candles, params).map((r) => ({
        title: r.title,
        winRatePct: r.result.winRatePct,
        netProfitPct: r.result.netProfitPct,
        totalTrades: r.result.totalTrades,
      }));
      res.json({ result, presets });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Ошибка тестирования на истории',
      });
    }
  });

  app.get('/api/chart', async (req, res) => {
    const rawSymbol = String(req.query.symbol ?? 'BTC/USDT');
    const rawTf = String(req.query.timeframe ?? '15m') as Timeframe;
    if (!INSTRUMENT_MAP.has(rawSymbol) || !ALLOWED_TIMEFRAMES.has(rawTf)) {
      res.status(400).json({ error: 'Invalid symbol or timeframe' });
      return;
    }
    try {
      const { enriched, formatted, market } = await analyzePairForOutput(rawSymbol, rawTf, 'spot');
      const png = renderTradeChartPng({
        symbol: rawSymbol,
        timeframe: rawTf,
        candles: enriched,
        mode: 'SIGNAL',
        direction: formatted.verdict === 'DOWN' ? 'SELL' : 'BUY',
        entryPrice: market.livePrice,
        slPrice: formatted.slPrice,
        tpPrice: formatted.tpPrice,
        scoreLabel: `SCORE ${formatted.activeScore}/9`,
      });
      res.setHeader('Content-Type', 'image/png');
      res.send(png);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Chart render error' });
    }
  });

  app.post('/api/telegram/send', async (req, res) => {
    const body = (req.body ?? {}) as {
      symbol?: string;
      timeframe?: Timeframe;
      network?: FeedSource;
      stopLossPct?: number;
      takeProfitPct?: number;
    };

    const symbol = typeof body.symbol === 'string' ? body.symbol : 'BTC/USDT';
    const timeframe = (typeof body.timeframe === 'string' ? body.timeframe : '15m') as Timeframe;
    const feed: FeedSource =
      body.network === 'bybit'
        ? 'bybit'
        : body.network === 'testnet'
        ? 'testnet'
        : 'spot';

    if (!INSTRUMENT_MAP.has(symbol)) {
      res.status(400).json({ error: 'Неподдерживаемый торговый инструмент' });
      return;
    }
    if (!ALLOWED_TIMEFRAMES.has(timeframe)) {
      res.status(400).json({ error: 'Неподдерживаемый таймфрейм' });
      return;
    }

    if (!process.env.TELEGRAM_BOT_TOKEN || !process.env.TELEGRAM_CHAT_ID) {
      res.status(400).json({
        error:
          'Сервер пока не видит TELEGRAM_BOT_TOKEN и TELEGRAM_CHAT_ID. Добавьте их в панель Secrets.',
      });
      return;
    }

    const slPct =
      typeof body.stopLossPct === 'number' && Number.isFinite(body.stopLossPct)
        ? clamp(body.stopLossPct / 100, 0.002, 0.5)
        : bot.config.stopLossPct;
    const tpPct =
      typeof body.takeProfitPct === 'number' && Number.isFinite(body.takeProfitPct)
        ? clamp(body.takeProfitPct / 100, 0.002, 1)
        : bot.config.takeProfitPct;

    try {
      const { formatted, market } = await analyzePairForOutput(
        symbol,
        timeframe,
        feed,
        slPct,
        tpPct
      );
      const sourceNote = formatMarketOriginLabel(market.source);
      const fullMsg =
        `${formatted.telegramText}\n\n` +
        `<i>Источник: ${escapeTgHtml(sourceNote)} · Информационный анализ, не финансовый совет.</i>`;

      const dispatched = await bot.dispatchTelegram(
        fullMsg,
        buildAnalysisInlineKeyboard(symbol, timeframe)
      );
      if (!dispatched) {
        res.status(502).json({
          error: 'Telegram API отклонил отправку. Проверьте токен бота, chat_id и нажмите /start у бота.',
        });
        return;
      }

      bot.logTelegram('signal', `Отправлено в TG: ${symbol} (${timeframe})`, fullMsg, true);
      res.json({ ok: true, sentAt: formatTimestamp() });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Ошибка отправки сигнала в Telegram',
      });
    }
  });

  app.post('/api/bot/config', async (req, res) => {
    const body = req.body as Partial<BotConfig>;
    if (!body || typeof body !== 'object') {
      res.status(400).json({ error: 'Invalid payload' });
      return;
    }

    if (Array.isArray(body.symbols)) {
      const validSymbols = body.symbols.filter((s): s is string => ALLOWED_SYMBOLS.has(s));
      if (validSymbols.length > 0) {
        bot.config.symbols = Array.from(new Set(validSymbols));
      }
    }

    if (Array.isArray(body.timeframes)) {
      const validTfs = body.timeframes.filter((t): t is Timeframe =>
        ALLOWED_TIMEFRAMES.has(t as Timeframe)
      );
      if (validTfs.length > 0) {
        bot.config.timeframes = Array.from(new Set(validTfs));
      }
    }

    if (typeof body.riskPerTrade === 'number' && Number.isFinite(body.riskPerTrade)) {
      bot.config.riskPerTrade = clamp(body.riskPerTrade, 0.002, 0.1);
    }
    if (typeof body.stopLossPct === 'number' && Number.isFinite(body.stopLossPct)) {
      bot.config.stopLossPct = clamp(body.stopLossPct, 0.003, 0.2);
    }
    if (typeof body.takeProfitPct === 'number' && Number.isFinite(body.takeProfitPct)) {
      bot.config.takeProfitPct = clamp(body.takeProfitPct, 0.005, 0.5);
    }
    if (typeof body.minScore === 'number' && Number.isFinite(body.minScore)) {
      bot.config.minScore = Math.round(clamp(body.minScore, 1, 9));
    }
    if (typeof body.maxPositions === 'number' && Number.isFinite(body.maxPositions)) {
      bot.config.maxPositions = Math.round(clamp(body.maxPositions, 1, 8));
    }
    if (body.indicators && typeof body.indicators === 'object') {
      const ind = body.indicators;
      bot.config.indicators = {
        emaFast: Math.round(clamp(Number(ind.emaFast ?? bot.config.indicators.emaFast), 3, 50)),
        emaSlow: Math.round(clamp(Number(ind.emaSlow ?? bot.config.indicators.emaSlow), 8, 100)),
        rsiPeriod: Math.round(clamp(Number(ind.rsiPeriod ?? bot.config.indicators.rsiPeriod), 5, 30)),
        rsiOs: Math.round(clamp(Number(ind.rsiOs ?? bot.config.indicators.rsiOs), 10, 45)),
        rsiOb: Math.round(clamp(Number(ind.rsiOb ?? bot.config.indicators.rsiOb), 55, 90)),
        macdFast: Math.round(clamp(Number(ind.macdFast ?? bot.config.indicators.macdFast), 5, 30)),
        macdSlow: Math.round(clamp(Number(ind.macdSlow ?? bot.config.indicators.macdSlow), 12, 60)),
        macdSig: Math.round(clamp(Number(ind.macdSig ?? bot.config.indicators.macdSig), 3, 20)),
      };
    }

    const state = await bot.runScan();
    res.json(state);
  });

  app.post('/api/bot/trade', async (req, res) => {
    const { symbol, timeframe, direction, reason, score } = req.body as {
      symbol?: string;
      timeframe?: Timeframe;
      direction?: 'BUY' | 'SELL';
      reason?: string;
      score?: number;
    };

    if (!symbol || !ALLOWED_SYMBOLS.has(symbol)) {
      res.status(400).json({ error: 'Invalid symbol' });
      return;
    }
    const tf: Timeframe = timeframe && ALLOWED_TIMEFRAMES.has(timeframe) ? timeframe : '15m';
    if (direction !== 'BUY' && direction !== 'SELL') {
      res.status(400).json({ error: 'Invalid direction' });
      return;
    }
    if (bot.openPositions.has(symbol)) {
      res.status(409).json({ error: `Позиция по ${symbol} уже открыта` });
      return;
    }
    if (bot.openPositions.size >= bot.config.maxPositions) {
      res.status(409).json({
        error: `Достигнут лимит открытых позиций (${bot.config.maxPositions})`,
      });
      return;
    }

    const latest = await fetchLatestPrice(symbol);
    const sig: TradingSignal = {
      id: `man_${Date.now()}`,
      symbol,
      timeframe: tf,
      direction,
      reason: typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 120) : 'Ручная симуляция',
      timestamp: formatTimestamp(),
      price: latest.price,
      score: typeof score === 'number' && Number.isFinite(score) ? Math.round(clamp(score, 0, 9)) : 0,
      executed: false,
    };

    const tgMsg =
      `<b>${direction === 'BUY' ? '🟢 ВВЕРХ ⬆️' : '🔴 ВНИЗ ⬇️'}</b>\n\n` +
      `📊 <b>Пара:</b> ${sig.symbol}\n` +
      `⏱️ <b>ТФ:</b> ${sig.timeframe}\n` +
      `💰 <b>Цена:</b> ${sig.price.toFixed(4)}\n` +
      `🎯 <b>Балл:</b> ${sig.score}/9\n` +
      `📝 <b>Причина:</b> ${sig.reason}\n` +
      `🕐 ${sig.timestamp}`;
    const dispatched = await bot.dispatchTelegram(tgMsg);
    bot.logTelegram('signal', `Ручной сигнал ${sig.direction} ${sig.symbol}`, tgMsg, dispatched);

    await bot.executeTrade(sig);
    bot.signals.unshift(sig);
    res.json(bot.getState());
  });

  app.post('/api/bot/positions/close', async (req, res) => {
    const { symbol } = req.body as { symbol?: string };
    if (!symbol || !ALLOWED_SYMBOLS.has(symbol)) {
      res.status(400).json({ error: 'Invalid symbol' });
      return;
    }
    const closed = await bot.closePosition(symbol, undefined, '🔒 Закрыто вручную');
    if (!closed) {
      res.status(404).json({ error: 'Position not found' });
      return;
    }
    res.json(bot.getState());
  });

  app.post('/api/bot/reset', async (_req, res) => {
    bot.balance = bot.initialBalance;
    bot.openPositions.clear();
    bot.closedTrades = [];
    bot.signals = [];
    bot.telegramLogs = [];
    bot.logTelegram(
      'startup',
      'Симуляция сброшена',
      `<b>🤖 БАЛАНС СБРОШЕН</b>\n\n💼 Стартовый депозит: ${bot.balance.toFixed(2)} USDT\n🧪 СИМУЛЯЦИЯ`,
      false
    );
    const state = await bot.runScan();
    res.json(state);
  });

  const hasDevDeps = fs.existsSync(path.resolve(__dirname, 'node_modules/typescript'));
  const isProd = process.env.NODE_ENV === 'production' || !hasDevDeps;
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    } else {
      app.get('/', (_req, res) => {
        res.json({ ok: true, service: 'Sober Trade Telegram Bot' });
      });
    }
  }

  const PORT = isProd ? Number(process.env.PORT) || 3000 : 3000;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`AutoTradingBot server listening on http://0.0.0.0:${PORT} (${isProd ? 'production' : 'dev'})`);
  });
}

process.on('unhandledRejection', (err) => {
  console.error('Unhandled promise rejection:', err);
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught exception:', err);
});

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
