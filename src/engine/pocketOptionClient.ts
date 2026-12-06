import crypto from 'node:crypto';
import WebSocket from 'ws';
import type { Candle, Timeframe } from '../types/trading.ts';

export type OtcCategory = 'otc_fx' | 'otc_other';

export interface PocketOtcInstrument {
  symbol: string; // e.g. EURUSD_otc
  label: string; // e.g. EUR/USD OTC
  category: OtcCategory;
  quoteUnit: string;
  priceDecimals: number;
  aliases: string[];
}

export const POCKET_OTC_INSTRUMENTS: PocketOtcInstrument[] = [
  // Валютные пары OTC (23)
  {
    symbol: 'EURUSD_otc',
    label: 'EUR/USD OTC',
    category: 'otc_fx',
    quoteUnit: 'USD',
    priceDecimals: 5,
    aliases: ['EURUSD', 'EUR/USD'],
  },
  {
    symbol: 'GBPUSD_otc',
    label: 'GBP/USD OTC',
    category: 'otc_fx',
    quoteUnit: 'USD',
    priceDecimals: 5,
    aliases: ['GBPUSD', 'GBP/USD'],
  },
  {
    symbol: 'USDJPY_otc',
    label: 'USD/JPY OTC',
    category: 'otc_fx',
    quoteUnit: 'JPY',
    priceDecimals: 3,
    aliases: ['USDJPY', 'USD/JPY'],
  },
  {
    symbol: 'USDCHF_otc',
    label: 'USD/CHF OTC',
    category: 'otc_fx',
    quoteUnit: 'CHF',
    priceDecimals: 5,
    aliases: ['USDCHF', 'USD/CHF'],
  },
  {
    symbol: 'USDCAD_otc',
    label: 'USD/CAD OTC',
    category: 'otc_fx',
    quoteUnit: 'CAD',
    priceDecimals: 5,
    aliases: ['USDCAD', 'USD/CAD'],
  },
  {
    symbol: 'AUDUSD_otc',
    label: 'AUD/USD OTC',
    category: 'otc_fx',
    quoteUnit: 'USD',
    priceDecimals: 5,
    aliases: ['AUDUSD', 'AUD/USD'],
  },
  {
    symbol: 'AUDCAD_otc',
    label: 'AUD/CAD OTC',
    category: 'otc_fx',
    quoteUnit: 'CAD',
    priceDecimals: 5,
    aliases: ['AUDCAD', 'AUD/CAD'],
  },
  {
    symbol: 'AUDCHF_otc',
    label: 'AUD/CHF OTC',
    category: 'otc_fx',
    quoteUnit: 'CHF',
    priceDecimals: 5,
    aliases: ['AUDCHF', 'AUD/CHF'],
  },
  {
    symbol: 'AUDJPY_otc',
    label: 'AUD/JPY OTC',
    category: 'otc_fx',
    quoteUnit: 'JPY',
    priceDecimals: 3,
    aliases: ['AUDJPY', 'AUD/JPY'],
  },
  {
    symbol: 'AUDNZD_otc',
    label: 'AUD/NZD OTC',
    category: 'otc_fx',
    quoteUnit: 'NZD',
    priceDecimals: 5,
    aliases: ['AUDNZD', 'AUD/NZD'],
  },
  {
    symbol: 'EURGBP_otc',
    label: 'EUR/GBP OTC',
    category: 'otc_fx',
    quoteUnit: 'GBP',
    priceDecimals: 5,
    aliases: ['EURGBP', 'EUR/GBP'],
  },
  {
    symbol: 'EURJPY_otc',
    label: 'EUR/JPY OTC',
    category: 'otc_fx',
    quoteUnit: 'JPY',
    priceDecimals: 3,
    aliases: ['EURJPY', 'EUR/JPY'],
  },
  {
    symbol: 'EURCHF_otc',
    label: 'EUR/CHF OTC',
    category: 'otc_fx',
    quoteUnit: 'CHF',
    priceDecimals: 5,
    aliases: ['EURCHF', 'EUR/CHF'],
  },
  {
    symbol: 'EURNZD_otc',
    label: 'EUR/NZD OTC',
    category: 'otc_fx',
    quoteUnit: 'NZD',
    priceDecimals: 5,
    aliases: ['EURNZD', 'EUR/NZD'],
  },
  {
    symbol: 'GBPAUD_otc',
    label: 'GBP/AUD OTC',
    category: 'otc_fx',
    quoteUnit: 'AUD',
    priceDecimals: 5,
    aliases: ['GBPAUD', 'GBP/AUD'],
  },
  {
    symbol: 'GBPJPY_otc',
    label: 'GBP/JPY OTC',
    category: 'otc_fx',
    quoteUnit: 'JPY',
    priceDecimals: 3,
    aliases: ['GBPJPY', 'GBP/JPY'],
  },
  {
    symbol: 'CADCHF_otc',
    label: 'CAD/CHF OTC',
    category: 'otc_fx',
    quoteUnit: 'CHF',
    priceDecimals: 5,
    aliases: ['CADCHF', 'CAD/CHF'],
  },
  {
    symbol: 'CADJPY_otc',
    label: 'CAD/JPY OTC',
    category: 'otc_fx',
    quoteUnit: 'JPY',
    priceDecimals: 3,
    aliases: ['CADJPY', 'CAD/JPY'],
  },
  {
    symbol: 'CHFJPY_otc',
    label: 'CHF/JPY OTC',
    category: 'otc_fx',
    quoteUnit: 'JPY',
    priceDecimals: 3,
    aliases: ['CHFJPY', 'CHF/JPY'],
  },
  {
    symbol: 'NZDJPY_otc',
    label: 'NZD/JPY OTC',
    category: 'otc_fx',
    quoteUnit: 'JPY',
    priceDecimals: 3,
    aliases: ['NZDJPY', 'NZD/JPY'],
  },
  {
    symbol: 'NZDUSD_otc',
    label: 'NZD/USD OTC',
    category: 'otc_fx',
    quoteUnit: 'USD',
    priceDecimals: 5,
    aliases: ['NZDUSD', 'NZ/USD'],
  },
  {
    symbol: 'EURRUB_otc',
    label: 'EUR/RUB OTC',
    category: 'otc_fx',
    quoteUnit: 'RUB',
    priceDecimals: 4,
    aliases: ['EURRUB', 'EUR/RUB'],
  },
  {
    symbol: 'USDRUB_otc',
    label: 'USD/RUB OTC',
    category: 'otc_fx',
    quoteUnit: 'RUB',
    priceDecimals: 4,
    aliases: ['USDRUB', 'USD/RUB'],
  },

  // Сырьё, индексы и акции OTC (14)
  {
    symbol: 'XAUUSD_otc',
    label: 'Золото OTC',
    category: 'otc_other',
    quoteUnit: 'USD',
    priceDecimals: 2,
    aliases: ['XAUUSD_OTC', 'GOLD_OTC', 'XAU_OTC'],
  },
  {
    symbol: 'XAGUSD_otc',
    label: 'Серебро OTC',
    category: 'otc_other',
    quoteUnit: 'USD',
    priceDecimals: 3,
    aliases: ['XAGUSD_OTC', 'SILVER_OTC'],
  },
  {
    symbol: 'UKBrent_otc',
    label: 'Нефть Brent OTC',
    category: 'otc_other',
    quoteUnit: 'USD',
    priceDecimals: 2,
    aliases: ['BRENT_OTC', 'UKBRENT_OTC'],
  },
  {
    symbol: 'USCrude_otc',
    label: 'Нефть WTI OTC',
    category: 'otc_other',
    quoteUnit: 'USD',
    priceDecimals: 2,
    aliases: ['WTI_OTC', 'USCRUDE_OTC'],
  },
  {
    symbol: 'SP500_otc',
    label: 'S&P 500 OTC',
    category: 'otc_other',
    quoteUnit: 'USD',
    priceDecimals: 2,
    aliases: ['SP500_OTC'],
  },
  {
    symbol: 'NASUSD_otc',
    label: 'Nasdaq 100 OTC',
    category: 'otc_other',
    quoteUnit: 'USD',
    priceDecimals: 2,
    aliases: ['NASUSD_OTC', 'NASDAQ_OTC'],
  },
  {
    symbol: '#AAPL_otc',
    label: 'Apple OTC',
    category: 'otc_other',
    quoteUnit: 'USD',
    priceDecimals: 2,
    aliases: ['AAPL_OTC', 'APPLE_OTC'],
  },
  {
    symbol: '#TSLA_otc',
    label: 'Tesla OTC',
    category: 'otc_other',
    quoteUnit: 'USD',
    priceDecimals: 2,
    aliases: ['TSLA_OTC', 'TESLA_OTC'],
  },
  {
    symbol: '#MSFT_otc',
    label: 'Microsoft OTC',
    category: 'otc_other',
    quoteUnit: 'USD',
    priceDecimals: 2,
    aliases: ['MSFT_OTC'],
  },
  {
    symbol: '#AMZN_otc',
    label: 'Amazon OTC',
    category: 'otc_other',
    quoteUnit: 'USD',
    priceDecimals: 2,
    aliases: ['AMZN_OTC'],
  },
  {
    symbol: '#NFLX_otc',
    label: 'Netflix OTC',
    category: 'otc_other',
    quoteUnit: 'USD',
    priceDecimals: 2,
    aliases: ['NFLX_OTC'],
  },
  {
    symbol: '#BA_otc',
    label: 'Boeing OTC',
    category: 'otc_other',
    quoteUnit: 'USD',
    priceDecimals: 2,
    aliases: ['BA_OTC', 'BOEING_OTC'],
  },
  {
    symbol: '#VISA_otc',
    label: 'Visa OTC',
    category: 'otc_other',
    quoteUnit: 'USD',
    priceDecimals: 2,
    aliases: ['VISA_OTC', 'V_OTC'],
  },
  {
    symbol: '#BABA_otc',
    label: 'Alibaba OTC',
    category: 'otc_other',
    quoteUnit: 'USD',
    priceDecimals: 2,
    aliases: ['BABA_OTC', 'ALIBABA_OTC'],
  },
];

export const POCKET_OTC_MAP = new Map<string, PocketOtcInstrument>(
  POCKET_OTC_INSTRUMENTS.map((item) => [item.symbol, item])
);

export function getPocketOtcInstrument(symbol: string): PocketOtcInstrument | undefined {
  return POCKET_OTC_MAP.get(symbol);
}

export function getPocketOtcByCategory(cat: OtcCategory): PocketOtcInstrument[] {
  return POCKET_OTC_INSTRUMENTS.filter((item) => item.category === cat);
}

export interface ParsedPocketSsid {
  authFrame: string; // Full 42["auth",{...}] string
  sessionToken: string;
  isDemo: boolean;
  uid: number | null;
  hash: string;
}

export function parsePocketSsid(rawInput: string): ParsedPocketSsid | null {
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.length < 16 || trimmed.length > 4096) return null;

  let jsonPayloadStr = '';
  if (trimmed.startsWith('42[')) {
    try {
      const arr = JSON.parse(trimmed.slice(2)) as unknown;
      if (!Array.isArray(arr) || arr[0] !== 'auth' || !arr[1] || typeof arr[1] !== 'object') {
        return null;
      }
      jsonPayloadStr = JSON.stringify(arr[1]);
    } catch {
      return null;
    }
  } else if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      if (!obj || typeof obj.session !== 'string' || obj.session.trim().length < 6) {
        return null;
      }
      jsonPayloadStr = JSON.stringify(obj);
    } catch {
      return null;
    }
  } else {
    return null;
  }

  let parsedObj: Record<string, unknown>;
  try {
    parsedObj = JSON.parse(jsonPayloadStr) as Record<string, unknown>;
  } catch {
    return null;
  }

  const sessionToken = typeof parsedObj.session === 'string' ? parsedObj.session.trim() : '';
  if (sessionToken.length < 6) return null;

  const isDemo = parsedObj.isDemo === 0 || parsedObj.isDemo === false ? false : true;
  const uid =
    typeof parsedObj.uid === 'number' && Number.isFinite(parsedObj.uid)
      ? parsedObj.uid
      : typeof parsedObj.uid === 'string' && /^\d+$/.test(parsedObj.uid)
      ? Number(parsedObj.uid)
      : null;

  const authFrame = `42${JSON.stringify(['auth', parsedObj])}`;
  const hash = crypto.createHash('sha256').update(authFrame).digest('hex').slice(0, 16);

  return {
    authFrame,
    sessionToken,
    isDemo,
    uid,
    hash,
  };
}

export function maskPocketSsid(rawSsid: string): string {
  const parsed = parsePocketSsid(rawSsid);
  if (!parsed) return 'Некорректный формат';
  const tok = parsed.sessionToken;
  const maskedTok = tok.length > 8 ? `${tok.slice(0, 4)}…${tok.slice(-4)}` : '****';
  const mode = parsed.isDemo ? 'Демо' : 'Реал';
  const uidPart = parsed.uid ? `uid:${parsed.uid}` : 'uid:—';
  return `${mode} · ${uidPart} · ${maskedTok}`;
}

export const POCKET_PERIOD_SECONDS: Record<Timeframe, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '4h': 14400,
  '1d': 86400,
};

const HISTORY_OFFSETS_SEC: Record<number, number> = {
  60: 9_000, // 150 bars of 1m
  300: 45_000, // 150 bars of 5m
  900: 135_000, // 150 bars of 15m
  1800: 270_000, // 150 bars of 30m
  3600: 540_000, // 150 bars of 1h
  14400: 2_160_000, // 150 bars of 4h
  86400: 12_960_000, // 150 bars of 1d
};

const DEMO_REGIONS = [
  'wss://demo-api-eu.po.market/socket.io/?EIO=4&transport=websocket',
  'wss://try-demo-eu.po.market/socket.io/?EIO=4&transport=websocket',
  'wss://api-eu.po.market/socket.io/?EIO=4&transport=websocket',
  'wss://api-spb.po.market/socket.io/?EIO=4&transport=websocket',
  'wss://api-fr2.po.market/socket.io/?EIO=4&transport=websocket',
  'wss://api-us-north.po.market/socket.io/?EIO=4&transport=websocket',
  'wss://api-sc.po.market/socket.io/?EIO=4&transport=websocket',
];

const REAL_REGIONS = [
  'wss://api-eu.po.market/socket.io/?EIO=4&transport=websocket',
  'wss://api-spb.po.market/socket.io/?EIO=4&transport=websocket',
  'wss://api-fr2.po.market/socket.io/?EIO=4&transport=websocket',
  'wss://api-us-north.po.market/socket.io/?EIO=4&transport=websocket',
  'wss://api-sc.po.market/socket.io/?EIO=4&transport=websocket',
  'wss://api-hk.po.market/socket.io/?EIO=4&transport=websocket',
];

export interface PocketAccountInfo {
  connected: boolean;
  region: string;
  isDemo: boolean;
  uid: number | null;
  balance: number | null;
  payoutsCount: number;
}

export interface PocketFetchResult {
  candles: Candle[];
  livePrice: number;
  change24hPct: number;
  payoutPct: number | null;
  region: string;
  balance: number | null;
  isDemo: boolean;
}

function parseRawPoCandles(raw: unknown[], periodSec: number): Candle[] {
  const out: Candle[] = [];
  const periodMs = periodSec * 1000;
  const nowMs = Date.now();
  for (const item of raw) {
    if (Array.isArray(item) && item.length >= 5) {
      // Pocket Option changeSymbol format: [timestampSec, open, close, high, low]
      const tsSec = Number(item[0]);
      const open = Number(item[1]);
      const close = Number(item[2]);
      const high = Number(item[3]);
      const low = Number(item[4]);
      if (
        Number.isFinite(tsSec) &&
        Number.isFinite(open) &&
        Number.isFinite(close) &&
        Number.isFinite(high) &&
        Number.isFinite(low) &&
        open > 0
      ) {
        const tsMs = tsSec > 1e12 ? tsSec : Math.floor(tsSec) * 1000;
        const alignedTs = Math.floor(tsMs / periodMs) * periodMs;
        const closeTime = alignedTs + periodMs - 1;
        out.push({
          ts: alignedTs,
          closeTime,
          open,
          high: Math.max(high, open, close),
          low: Math.min(low, open, close),
          close,
          vol: 1,
          isClosed: closeTime <= nowMs,
        });
      }
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      const obj = item as Record<string, unknown>;
      const tsSec = Number(obj.time ?? obj.timestamp ?? obj.ts);
      const open = Number(obj.open);
      const high = Number(obj.high);
      const low = Number(obj.low);
      const close = Number(obj.close);
      if (
        Number.isFinite(tsSec) &&
        Number.isFinite(open) &&
        Number.isFinite(close) &&
        Number.isFinite(high) &&
        Number.isFinite(low) &&
        open > 0
      ) {
        const tsMs = tsSec > 1e12 ? tsSec : Math.floor(tsSec) * 1000;
        const alignedTs = Math.floor(tsMs / periodMs) * periodMs;
        const closeTime = alignedTs + periodMs - 1;
        out.push({
          ts: alignedTs,
          closeTime,
          open,
          high: Math.max(high, open, close),
          low: Math.min(low, open, close),
          close,
          vol: 1,
          isClosed: closeTime <= nowMs,
        });
      }
    }
  }
  return out;
}

class PocketWsClient {
  private readonly parsed: ParsedPocketSsid;
  private ws: WebSocket | null = null;
  private region = '';
  private authenticated = false;
  private balance: number | null = null;
  private lastUsedAt = Date.now();
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pendingBinaryEvent: string | null = null;
  private connectPromise: Promise<void> | null = null;
  private requestMutex: Promise<unknown> = Promise.resolve();

  private payouts = new Map<string, { payout: number; isOtc: boolean; tradable: boolean }>();
  private liveTicks = new Map<string, { price: number; tsMs: number }>();

  private authResolve: (() => void) | null = null;
  private authReject: ((err: Error) => void) | null = null;

  private pendingChangeWaiter: {
    asset: string;
    periodSec: number;
    resolve: (data: { candles: Candle[]; ticks: Array<[number, number]> }) => void;
    reject: (err: Error) => void;
  } | null = null;

  private pendingHistoryWaiter: {
    asset: string;
    periodSec: number;
    resolve: (candles: Candle[]) => void;
  } | null = null;

  constructor(parsed: ParsedPocketSsid) {
    this.parsed = parsed;
  }

  get idleMs(): number {
    return Date.now() - this.lastUsedAt;
  }

  getAccountInfo(): PocketAccountInfo {
    return {
      connected: Boolean(this.ws && this.ws.readyState === WebSocket.OPEN && this.authenticated),
      region: this.region || '-',
      isDemo: this.parsed.isDemo,
      uid: this.parsed.uid,
      balance: this.balance,
      payoutsCount: this.payouts.size,
    };
  }

  close() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    this.authenticated = false;
    if (this.ws) {
      try {
        this.ws.removeAllListeners();
        this.ws.terminate();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.connectPromise = null;
  }

  private async ensureConnected(): Promise<void> {
    this.lastUsedAt = Date.now();
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.authenticated) {
      return;
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.connectPromise = this.connectWithFallback().finally(() => {
      this.connectPromise = null;
    });
    return this.connectPromise;
  }

  private async connectWithFallback(): Promise<void> {
    this.close();
    const urls = this.parsed.isDemo ? DEMO_REGIONS : REAL_REGIONS;
    let lastError = 'Не удалось подключиться к серверам Pocket Option';

    for (const url of urls) {
      try {
        await this.tryConnectSingle(url);
        return;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        // Immediate fail on explicit auth rejection so we don't spam other servers with bad SSID
        if (lastError.includes('SSID отклонён')) {
          throw new Error(lastError);
        }
        this.close();
      }
    }
    throw new Error(lastError);
  }

  private tryConnectSingle(url: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const doneOk = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolve();
      };
      const doneErr = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        reject(err);
      };

      const timeout = setTimeout(() => {
        doneErr(new Error('Таймаут авторизации Pocket Option (проверьте SSID или сеть)'));
      }, 8500);

      const ws = new WebSocket(url, {
        family: 4,
        handshakeTimeout: 6000,
        headers: {
          Origin: 'https://pocketoption.com',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        },
      });
      this.ws = ws;
      this.region = url.split('//')[1]?.split('.')[0] ?? 'po.market';
      this.authenticated = false;
      this.authResolve = doneOk;
      this.authReject = doneErr;

      ws.on('message', (data, isBinary) => {
        this.handleRawFrame(data, isBinary);
      });

      ws.on('error', (err) => {
        doneErr(new Error(`Ошибка WebSocket Pocket Option: ${err.message}`));
      });

      ws.on('close', () => {
        this.authenticated = false;
        if (!settled) {
          doneErr(new Error('Pocket Option закрыл соединение (SSID устарел или отклонён)'));
        }
        if (this.pendingChangeWaiter) {
          const w = this.pendingChangeWaiter;
          this.pendingChangeWaiter = null;
          w.reject(new Error('Соединение с Pocket Option прервано'));
        }
      });
    });
  }

  private sendRaw(text: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(text);
    }
  }

  private startHeartbeat() {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.sendRaw('42["ps"]');
      }
    }, 20_000);
  }

  private handleRawFrame(rawData: WebSocket.RawData, isBinary: boolean) {
    const str = Buffer.isBuffer(rawData)
      ? rawData.toString('utf8')
      : Array.isArray(rawData)
      ? Buffer.concat(rawData).toString('utf8')
      : Buffer.from(rawData as ArrayBuffer).toString('utf8');

    // Binary / bytes JSON payload attached to previous 451-[event, ...] or direct bytes JSON
    if (isBinary || str.startsWith('{') || str.startsWith('[[')) {
      const eventHint = this.pendingBinaryEvent;
      this.pendingBinaryEvent = null;
      this.handleJsonBytesPayload(str, eventHint);
      return;
    }

    if (str.startsWith('0') && str.includes('sid')) {
      this.sendRaw('40');
      return;
    }

    if (str === '2') {
      this.sendRaw('3');
      return;
    }

    if (str.startsWith('40') && str.includes('sid')) {
      this.sendRaw(this.parsed.authFrame);
      return;
    }

    if (str.startsWith('42') && str.includes('NotAuthorized')) {
      this.authenticated = false;
      this.authReject?.(
        new Error('SSID отклонён Pocket Option (NotAuthorized). Скопируйте свежий SSID из браузера.')
      );
      return;
    }

    if (str.startsWith('451-[')) {
      try {
        const parsed = JSON.parse(str.slice(4)) as unknown;
        if (Array.isArray(parsed) && typeof parsed[0] === 'string') {
          this.pendingBinaryEvent = parsed[0];
          // Some frames carry inline data without placeholder
          if (parsed[1] && typeof parsed[1] === 'object' && !('_placeholder' in (parsed[1] as object))) {
            this.pendingBinaryEvent = null;
            this.handleEventData(parsed[0], parsed[1]);
          }
        }
      } catch {
        // ignore parse error
      }
      return;
    }

    if (str.startsWith('42[')) {
      try {
        const parsed = JSON.parse(str.slice(2)) as unknown;
        if (Array.isArray(parsed) && typeof parsed[0] === 'string') {
          this.handleEventData(parsed[0], parsed[1]);
        }
      } catch {
        // ignore
      }
    }
  }

  private handleJsonBytesPayload(rawStr: string, eventHint: string | null) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawStr);
    } catch {
      return;
    }

    if (Array.isArray(parsed)) {
      // Payout matrix: [[5, "EURUSD_otc", "EUR/USD OTC", "currency", ...], ...]
      if (parsed.length > 0 && Array.isArray(parsed[0]) && parsed[0].length >= 10) {
        if (parsed[0][0] === 5 || typeof parsed[0][1] === 'string') {
          for (const row of parsed) {
            if (!Array.isArray(row) || row.length < 15) continue;
            const sym = String(row[1] ?? '');
            const payout = Number(row[5] ?? 0);
            const isOtc = Boolean(row[9]);
            const tradable = Boolean(row[14]);
            if (sym) {
              this.payouts.set(sym, {
                payout: Number.isFinite(payout) ? payout : 0,
                isOtc,
                tradable,
              });
            }
          }
          return;
        }
      }

      // Live stream ticks: [["EURUSD_otc", 1733500000.123, 1.08421], ...]
      if (
        eventHint === 'updateStream' ||
        (parsed.length > 0 &&
          Array.isArray(parsed[0]) &&
          parsed[0].length >= 3 &&
          typeof parsed[0][0] === 'string' &&
          typeof parsed[0][2] === 'number')
      ) {
        for (const tick of parsed) {
          if (!Array.isArray(tick) || tick.length < 3) continue;
          const sym = String(tick[0]);
          const tsRaw = Number(tick[1]);
          const price = Number(tick[2]);
          if (sym && Number.isFinite(price) && price > 0) {
            const tsMs = tsRaw > 1e12 ? tsRaw : tsRaw * 1000;
            this.liveTicks.set(sym, { price, tsMs });
          }
        }
        return;
      }

      // loadHistoryPeriod array of candles: [{ time, open, high, low, close }, ...] or [[...]]
      if (eventHint === 'loadHistoryPeriod' && this.pendingHistoryWaiter) {
        const w = this.pendingHistoryWaiter;
        this.pendingHistoryWaiter = null;
        const candles = parseRawPoCandles(parsed, w.periodSec);
        w.resolve(candles);
        return;
      }
      return;
    }

    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      // Auth / Balance confirmation
      if (typeof obj.balance === 'number' || 'uid' in obj) {
        if (typeof obj.balance === 'number' && Number.isFinite(obj.balance)) {
          this.balance = obj.balance;
        }
        if (!this.authenticated) {
          this.authenticated = true;
          this.startHeartbeat();
          this.authResolve?.();
        }
      }

      // changeSymbol response: { asset, period, candles: [[ts, o, c, h, l], ...], history: [[ts, price], ...] }
      if (Array.isArray(obj.candles) && this.pendingChangeWaiter) {
        const asset = typeof obj.asset === 'string' ? obj.asset : '';
        const period = Number(obj.period ?? 0);
        if (
          (!asset || asset === this.pendingChangeWaiter.asset) &&
          (!period || period === this.pendingChangeWaiter.periodSec)
        ) {
          const w = this.pendingChangeWaiter;
          this.pendingChangeWaiter = null;
          const candles = parseRawPoCandles(obj.candles, w.periodSec);
          const ticks: Array<[number, number]> = [];
          if (Array.isArray(obj.history)) {
            for (const h of obj.history) {
              if (Array.isArray(h) && h.length >= 2) {
                const t = Number(h[0]);
                const p = Number(h[1]);
                if (Number.isFinite(t) && Number.isFinite(p) && p > 0) {
                  ticks.push([t > 1e12 ? t : t * 1000, p]);
                }
              }
            }
          }
          w.resolve({ candles, ticks });
          return;
        }
      }

      // Some versions wrap loadHistoryPeriod as { data: [...] } or { candles: [...] }
      if (
        (eventHint === 'loadHistoryPeriod' || Array.isArray(obj.data)) &&
        this.pendingHistoryWaiter
      ) {
        const rawList = Array.isArray(obj.data)
          ? obj.data
          : Array.isArray(obj.candles)
          ? obj.candles
          : [];
        const w = this.pendingHistoryWaiter;
        this.pendingHistoryWaiter = null;
        w.resolve(parseRawPoCandles(rawList, w.periodSec));
      }
    }
  }

  private handleEventData(event: string, data: unknown) {
    if (event === 'successauth') {
      if (data && typeof data === 'object') {
        const d = data as Record<string, unknown>;
        if (typeof d.balance === 'number') this.balance = d.balance;
      }
      if (!this.authenticated) {
        this.authenticated = true;
        this.startHeartbeat();
        this.authResolve?.();
      }
      return;
    }

    if (event === 'successupdateBalance' && data && typeof data === 'object') {
      const d = data as Record<string, unknown>;
      if (typeof d.balance === 'number') this.balance = d.balance;
      return;
    }

    if (event === 'updateHistoryNewFast' && data && typeof data === 'object') {
      this.handleJsonBytesPayload(JSON.stringify(data), 'updateHistoryNewFast');
      return;
    }

    if (event === 'loadHistoryPeriod' && data) {
      this.handleJsonBytesPayload(JSON.stringify(data), 'loadHistoryPeriod');
    }
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.requestMutex.then(fn, fn);
    this.requestMutex = next.catch(() => undefined);
    return next;
  }

  async verifyConnection(): Promise<PocketAccountInfo> {
    await this.ensureConnected();
    // Give server up to 400ms to push payout list after auth
    if (this.payouts.size === 0) {
      await new Promise((r) => setTimeout(r, 400));
    }
    return this.getAccountInfo();
  }

  async fetchCandles(asset: string, timeframe: Timeframe): Promise<PocketFetchResult> {
    return this.runSerialized(async () => {
      await this.ensureConnected();
      this.lastUsedAt = Date.now();
      const periodSec = POCKET_PERIOD_SECONDS[timeframe];

      const primary = await new Promise<{ candles: Candle[]; ticks: Array<[number, number]> }>(
        (resolve, reject) => {
          const timer = setTimeout(() => {
            if (this.pendingChangeWaiter?.asset === asset) {
              this.pendingChangeWaiter = null;
            }
            reject(new Error(`Pocket Option не вернул свечи для ${asset} (${timeframe})`));
          }, 7000);

          this.pendingChangeWaiter = {
            asset,
            periodSec,
            resolve: (res) => {
              clearTimeout(timer);
              resolve(res);
            },
            reject: (err) => {
              clearTimeout(timer);
              reject(err);
            },
          };

          this.sendRaw(`42${JSON.stringify(['changeSymbol', { asset, period: periodSec }])}`);
        }
      );

      let merged = [...primary.candles];

      // If Pocket Option returned fewer than 95 bars, backfill via loadHistoryPeriod
      if (merged.length < 95) {
        const oldestTsSec =
          merged.length > 0
            ? Math.floor(merged[0].ts / 1000)
            : Math.floor(Date.now() / 1000) + 7200;
        const extra = await new Promise<Candle[]>((resolve) => {
          const timer = setTimeout(() => {
            if (this.pendingHistoryWaiter?.asset === asset) {
              this.pendingHistoryWaiter = null;
            }
            resolve([]);
          }, 3000);

          this.pendingHistoryWaiter = {
            asset,
            periodSec,
            resolve: (bars) => {
              clearTimeout(timer);
              resolve(bars);
            },
          };

          const payload = {
            asset,
            index: 5000 + Math.floor(Math.random() * 4900),
            time: oldestTsSec + 3600,
            offset: HISTORY_OFFSETS_SEC[periodSec] ?? periodSec * 150,
            period: periodSec,
          };
          this.sendRaw(`42${JSON.stringify(['loadHistoryPeriod', payload])}`);
        });
        if (extra.length > 0) {
          merged = [...extra, ...merged];
        }
      }

      // Deduplicate and sort chronologically
      const byTs = new Map<number, Candle>();
      for (const c of merged) {
        byTs.set(c.ts, c);
      }

      // Fold tick stream into latest bar
      const periodMs = periodSec * 1000;
      const latestTickList = [...primary.ticks];
      const streamTick = this.liveTicks.get(asset);
      if (streamTick) {
        latestTickList.push([streamTick.tsMs, streamTick.price]);
      }
      for (const [tMs, price] of latestTickList) {
        const bucketTs = Math.floor(tMs / periodMs) * periodMs;
        const prev = byTs.get(bucketTs);
        if (prev) {
          prev.close = price;
          if (price > prev.high) prev.high = price;
          if (price < prev.low) prev.low = price;
        } else {
          const closeTime = bucketTs + periodMs - 1;
          byTs.set(bucketTs, {
            ts: bucketTs,
            closeTime,
            open: price,
            high: price,
            low: price,
            close: price,
            vol: 1,
            isClosed: closeTime <= Date.now(),
          });
        }
      }

      const candles = Array.from(byTs.values())
        .sort((a, b) => a.ts - b.ts)
        .slice(-180);

      if (candles.length < 30) {
        throw new Error(
          `Недостаточно OTC-свечей для ${asset} (${candles.length} шт.). Попробуйте другую пару или ТФ.`
        );
      }

      const lastCandle = candles[candles.length - 1];
      const livePrice = streamTick?.price ?? lastCandle.close;
      const refIdx = Math.max(0, candles.length - 25);
      const refClose = candles[refIdx].close;
      const change24hPct = refClose > 0 ? ((livePrice - refClose) / refClose) * 100 : 0;
      const payoutInfo = this.payouts.get(asset);

      return {
        candles,
        livePrice,
        change24hPct,
        payoutPct: payoutInfo ? payoutInfo.payout : null,
        region: this.region,
        balance: this.balance,
        isDemo: this.parsed.isDemo,
      };
    });
  }
}

const sessionPool = new Map<string, PocketWsClient>();
const otcCandleCache = new Map<string, { data: PocketFetchResult; expiresAt: number }>();

// Sweep idle Pocket Option WebSocket connections every 60s
const sweepTimer = setInterval(() => {
  for (const [hash, client] of sessionPool.entries()) {
    if (client.idleMs > 5 * 60_000) {
      client.close();
      sessionPool.delete(hash);
    }
  }
}, 60_000);
if (typeof sweepTimer.unref === 'function') {
  sweepTimer.unref();
}

function getOrCreateWsClient(rawSsid: string): PocketWsClient {
  const parsed = parsePocketSsid(rawSsid);
  if (!parsed) {
    throw new Error(
      'Неверный формат SSID. Скопируйте полную строку 42["auth",{...}] из вкладки WS браузера.'
    );
  }
  let client = sessionPool.get(parsed.hash);
  if (!client) {
    if (sessionPool.size >= 10) {
      const oldestKey = sessionPool.keys().next().value;
      if (oldestKey) {
        sessionPool.get(oldestKey)?.close();
        sessionPool.delete(oldestKey);
      }
    }
    client = new PocketWsClient(parsed);
    sessionPool.set(parsed.hash, client);
  }
  return client;
}

export function disconnectPocketSession(rawSsid: string | null | undefined) {
  if (!rawSsid) return;
  const parsed = parsePocketSsid(rawSsid);
  if (!parsed) return;
  const existing = sessionPool.get(parsed.hash);
  if (existing) {
    existing.close();
    sessionPool.delete(parsed.hash);
  }
}

export async function verifyPocketSsidConnection(rawSsid: string): Promise<PocketAccountInfo> {
  const client = getOrCreateWsClient(rawSsid);
  return client.verifyConnection();
}

export async function fetchPocketOtcCandles(
  rawSsid: string,
  asset: string,
  timeframe: Timeframe
): Promise<PocketFetchResult> {
  const parsed = parsePocketSsid(rawSsid);
  if (!parsed) {
    throw new Error('Pocket Option SSID не настроен или повреждён.');
  }
  const cacheKey = `${parsed.hash}:${asset}:${timeframe}`;
  const now = Date.now();
  const cached = otcCandleCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.data;
  }

  const client = getOrCreateWsClient(rawSsid);
  const res = await client.fetchCandles(asset, timeframe);
  if (otcCandleCache.size > 120) otcCandleCache.clear();
  otcCandleCache.set(cacheKey, { data: res, expiresAt: Date.now() + 8_000 });
  return res;
}
