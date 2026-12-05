import { deflateSync } from 'node:zlib';
import type { EnrichedCandle, Timeframe } from '../types/trading.ts';

type Rgba = [number, number, number, number];

// Compact 5x7 ASCII bitmap font (each row is 5 bits, MSB on left)
const FONT_5X7: Record<string, number[]> = {
  ' ': [0, 0, 0, 0, 0, 0, 0],
  '!': [4, 4, 4, 4, 4, 0, 4],
  '"': [10, 10, 0, 0, 0, 0, 0],
  '#': [10, 31, 10, 10, 31, 10, 0],
  '$': [4, 15, 20, 14, 5, 30, 4],
  '%': [25, 26, 4, 4, 11, 19, 0],
  '&': [12, 18, 20, 8, 21, 18, 13],
  "'": [4, 4, 0, 0, 0, 0, 0],
  '(': [2, 4, 8, 8, 8, 4, 2],
  ')': [8, 4, 2, 2, 2, 4, 8],
  '*': [0, 21, 14, 31, 14, 21, 0],
  '+': [0, 4, 4, 31, 4, 4, 0],
  ',': [0, 0, 0, 0, 4, 4, 8],
  '-': [0, 0, 0, 31, 0, 0, 0],
  '.': [0, 0, 0, 0, 0, 12, 12],
  '/': [1, 2, 4, 4, 8, 16, 0],
  '0': [14, 17, 19, 21, 25, 17, 14],
  '1': [4, 12, 4, 4, 4, 4, 14],
  '2': [14, 17, 1, 6, 8, 16, 31],
  '3': [30, 1, 1, 14, 1, 1, 30],
  '4': [2, 6, 10, 18, 31, 2, 2],
  '5': [31, 16, 30, 1, 1, 17, 14],
  '6': [6, 8, 16, 30, 17, 17, 14],
  '7': [31, 1, 2, 4, 8, 8, 8],
  '8': [14, 17, 17, 14, 17, 17, 14],
  '9': [14, 17, 17, 15, 1, 2, 12],
  ':': [0, 12, 12, 0, 12, 12, 0],
  ';': [0, 12, 12, 0, 4, 4, 8],
  '<': [2, 4, 8, 16, 8, 4, 2],
  '=': [0, 0, 31, 0, 31, 0, 0],
  '>': [8, 4, 2, 1, 2, 4, 8],
  '?': [14, 17, 2, 4, 4, 0, 4],
  '@': [14, 17, 23, 21, 23, 16, 14],
  A: [14, 17, 17, 31, 17, 17, 17],
  B: [30, 17, 17, 30, 17, 17, 30],
  C: [14, 17, 16, 16, 16, 17, 14],
  D: [28, 18, 17, 17, 17, 18, 28],
  E: [31, 16, 16, 30, 16, 16, 31],
  F: [31, 16, 16, 30, 16, 16, 16],
  G: [14, 17, 16, 23, 17, 17, 15],
  H: [17, 17, 17, 31, 17, 17, 17],
  I: [14, 4, 4, 4, 4, 4, 14],
  J: [7, 2, 2, 2, 18, 18, 12],
  K: [17, 18, 20, 24, 20, 18, 17],
  L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17],
  N: [17, 25, 21, 19, 17, 17, 17],
  O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16],
  Q: [14, 17, 17, 17, 21, 18, 13],
  R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30],
  T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14],
  V: [17, 17, 17, 17, 17, 10, 4],
  W: [17, 17, 17, 21, 21, 27, 17],
  X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 10, 4, 4, 4, 4],
  Z: [31, 1, 2, 4, 8, 16, 31],
  '[': [14, 8, 8, 8, 8, 8, 14],
  ']': [14, 2, 2, 2, 2, 2, 14],
  '^': [4, 10, 17, 0, 0, 0, 0],
  '_': [0, 0, 0, 0, 0, 0, 31],
  '|': [4, 4, 4, 4, 4, 4, 4],
  '~': [0, 0, 8, 21, 2, 0, 0],
};

// Lowercase mapped to uppercase cleanly with smaller glyph reuse
const CHAR_ALIASES: Record<string, string> = {
  m: 'M',
  h: 'H',
  d: 'D',
};

const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[n] = c >>> 0;
  }
  return tbl;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const len = data.length;
  const out = Buffer.alloc(12 + len);
  out.writeUInt32BE(len, 0);
  out.write(type, 4, 4, 'ascii');
  Buffer.from(data.buffer, data.byteOffset, data.byteLength).copy(out, 8);
  const crc = crc32(out.subarray(4, 8 + len));
  out.writeUInt32BE(crc, 8 + len);
  return out;
}

class PixelCanvas {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;

  constructor(width: number, height: number, bg: Rgba) {
    this.width = width;
    this.height = height;
    this.data = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      const idx = i * 4;
      this.data[idx] = bg[0];
      this.data[idx + 1] = bg[1];
      this.data[idx + 2] = bg[2];
      this.data[idx + 3] = bg[3];
    }
  }

  blendPixel(x: number, y: number, color: Rgba) {
    const px = Math.round(x);
    const py = Math.round(y);
    if (px < 0 || py < 0 || px >= this.width || py >= this.height) return;
    const idx = (py * this.width + px) * 4;
    const a = color[3] / 255;
    if (a >= 0.99) {
      this.data[idx] = color[0];
      this.data[idx + 1] = color[1];
      this.data[idx + 2] = color[2];
      this.data[idx + 3] = 255;
      return;
    }
    const inv = 1 - a;
    this.data[idx] = Math.round(this.data[idx] * inv + color[0] * a);
    this.data[idx + 1] = Math.round(this.data[idx + 1] * inv + color[1] * a);
    this.data[idx + 2] = Math.round(this.data[idx + 2] * inv + color[2] * a);
    this.data[idx + 3] = 255;
  }

  fillRect(x: number, y: number, w: number, h: number, color: Rgba) {
    const x0 = Math.max(0, Math.round(x));
    const y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(this.width, Math.round(x + w));
    const y1 = Math.min(this.height, Math.round(y + h));
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        this.blendPixel(px, py, color);
      }
    }
  }

  strokeRect(x: number, y: number, w: number, h: number, color: Rgba) {
    this.fillRect(x, y, w, 1, color);
    this.fillRect(x, y + h - 1, w, 1, color);
    this.fillRect(x, y, 1, h, color);
    this.fillRect(x + w - 1, y, 1, h, color);
  }

  drawLine(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    color: Rgba,
    thickness = 1,
    dashed = false
  ) {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const steps = Math.max(Math.abs(dx), Math.abs(dy), 1);
    const half = Math.floor(thickness / 2);
    for (let i = 0; i <= steps; i++) {
      if (dashed && Math.floor(i / 6) % 2 === 1) continue;
      const px = Math.round(x0 + (dx * i) / steps);
      const py = Math.round(y0 + (dy * i) / steps);
      if (thickness <= 1) {
        this.blendPixel(px, py, color);
      } else {
        for (let oy = -half; oy <= half; oy++) {
          for (let ox = -half; ox <= half; ox++) {
            this.blendPixel(px + ox, py + oy, color);
          }
        }
      }
    }
  }

  fillCircle(cx: number, cy: number, r: number, color: Rgba) {
    const r2 = r * r;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy <= r2) {
          this.blendPixel(cx + dx, cy + dy, color);
        }
      }
    }
  }

  drawText(x: number, y: number, text: string, color: Rgba, scale = 1) {
    let cursorX = Math.round(x);
    const baseY = Math.round(y);
    for (const rawCh of text) {
      const ch = CHAR_ALIASES[rawCh] ?? rawCh.toUpperCase();
      const glyph = FONT_5X7[ch] ?? FONT_5X7[' '];
      for (let row = 0; row < 7; row++) {
        const bits = glyph[row];
        for (let col = 0; col < 5; col++) {
          if ((bits >> (4 - col)) & 1) {
            if (scale === 1) {
              this.blendPixel(cursorX + col, baseY + row, color);
            } else {
              this.fillRect(cursorX + col * scale, baseY + row * scale, scale, scale, color);
            }
          }
        }
      }
      cursorX += 6 * scale;
    }
  }

  measureText(text: string, scale = 1): number {
    return Math.max(0, text.length * 6 * scale - scale);
  }

  toPngBuffer(): Buffer {
    const stride = 1 + this.width * 4;
    const raw = Buffer.alloc(stride * this.height);
    for (let y = 0; y < this.height; y++) {
      const rowStart = y * stride;
      raw[rowStart] = 0; // Filter type 0 (None)
      const srcStart = y * this.width * 4;
      Buffer.from(this.data.buffer, this.data.byteOffset + srcStart, this.width * 4).copy(
        raw,
        rowStart + 1
      );
    }

    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(this.width, 0);
    ihdr.writeUInt32BE(this.height, 4);
    ihdr[8] = 8; // Bit depth
    ihdr[9] = 6; // RGBA
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    const compressed = deflateSync(raw, { level: 6 });
    const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    return Buffer.concat([
      sig,
      pngChunk('IHDR', ihdr),
      pngChunk('IDAT', compressed),
      pngChunk('IEND', Buffer.alloc(0)),
    ]);
  }
}

function fmtChartPrice(v: number): string {
  if (!Number.isFinite(v)) return '-';
  if (Math.abs(v) >= 1000) return v.toFixed(2);
  if (Math.abs(v) >= 10) return v.toFixed(3);
  return v.toFixed(4);
}

function fmtUtcHhMm(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

export interface TradeChartRenderParams {
  symbol: string;
  timeframe: Timeframe;
  candles: EnrichedCandle[];
  mode: 'SIGNAL' | 'ENTRY' | 'EXIT';
  direction?: 'BUY' | 'SELL';
  entryPrice?: number;
  entryTs?: number;
  exitPrice?: number;
  exitTs?: number;
  slPrice?: number;
  tpPrice?: number;
  pnlUsdt?: number;
  pnlPct?: number;
  scoreLabel?: string;
}

export function renderTradeChartPng(params: TradeChartRenderParams): Buffer {
  const W = 900;
  const H = 560;
  const bg: Rgba = [11, 17, 27, 255];
  const panelBg: Rgba = [15, 23, 36, 255];
  const gridCol: Rgba = [30, 41, 59, 255];
  const borderCol: Rgba = [51, 65, 85, 255];
  const textLight: Rgba = [241, 245, 249, 255];
  const textMuted: Rgba = [148, 163, 184, 255];
  const green: Rgba = [16, 185, 129, 255];
  const red: Rgba = [239, 68, 68, 255];
  const cyan: Rgba = [56, 189, 248, 255];
  const amber: Rgba = [245, 158, 11, 255];
  const violet: Rgba = [167, 139, 250, 255];

  const canvas = new PixelCanvas(W, H, bg);
  const viewCandles = params.candles.slice(-68);
  const n = viewCandles.length;
  if (n === 0) return canvas.toPngBuffer();

  // Header
  canvas.fillRect(0, 0, W, 48, [15, 23, 42, 255]);
  canvas.fillRect(0, 47, W, 1, borderCol);
  const title = `SOBER TRADE  ${params.symbol}  ${params.timeframe.toUpperCase()}`;
  canvas.drawText(20, 16, title, textLight, 2);

  let badgeText = 'ANALYSIS';
  let badgeBg: Rgba = [30, 58, 138, 255];
  let badgeTextCol: Rgba = [191, 219, 254, 255];
  if (params.mode === 'ENTRY') {
    badgeText = params.direction === 'SELL' ? 'ENTRY SELL' : 'ENTRY BUY';
    badgeBg = params.direction === 'SELL' ? [127, 29, 29, 255] : [6, 95, 70, 255];
    badgeTextCol = textLight;
  } else if (params.mode === 'EXIT') {
    const win = (params.pnlUsdt ?? 0) >= 0;
    const sign = win ? '+' : '';
    const pctStr =
      params.pnlPct !== undefined ? ` ${sign}${params.pnlPct.toFixed(1)}%` : '';
    badgeText = `${win ? 'EXIT WIN' : 'EXIT LOSS'}${pctStr}`;
    badgeBg = win ? [6, 95, 70, 255] : [127, 29, 29, 255];
    badgeTextCol = textLight;
  } else if (params.direction) {
    badgeText = params.direction === 'BUY' ? 'SIGNAL BUY' : 'SIGNAL SELL';
    badgeBg = params.direction === 'BUY' ? [6, 95, 70, 255] : [127, 29, 29, 255];
    badgeTextCol = textLight;
  }
  const badgeW = canvas.measureText(badgeText, 2) + 20;
  canvas.fillRect(W - badgeW - 18, 10, badgeW, 28, badgeBg);
  canvas.drawText(W - badgeW - 8, 17, badgeText, badgeTextCol, 2);

  // Price panel geometry
  const pLeft = 20;
  const pTop = 58;
  const pWidth = 770;
  const pHeight = 296;
  canvas.fillRect(pLeft, pTop, pWidth, pHeight, panelBg);
  canvas.strokeRect(pLeft, pTop, pWidth, pHeight, borderCol);

  // Determine min/max price including EMA, Entry, Exit, SL, TP
  let minP = Infinity;
  let maxP = -Infinity;
  for (const c of viewCandles) {
    if (c.low < minP) minP = c.low;
    if (c.high > maxP) maxP = c.high;
    if (c.emaFast !== null) {
      minP = Math.min(minP, c.emaFast);
      maxP = Math.max(maxP, c.emaFast);
    }
    if (c.emaSlow !== null) {
      minP = Math.min(minP, c.emaSlow);
      maxP = Math.max(maxP, c.emaSlow);
    }
  }
  for (const lvl of [params.entryPrice, params.exitPrice, params.slPrice, params.tpPrice]) {
    if (typeof lvl === 'number' && Number.isFinite(lvl) && lvl > 0) {
      minP = Math.min(minP, lvl);
      maxP = Math.max(maxP, lvl);
    }
  }
  if (!Number.isFinite(minP) || !Number.isFinite(maxP) || maxP <= minP) {
    const base = viewCandles[n - 1].close || 1;
    minP = base * 0.99;
    maxP = base * 1.01;
  }
  const pPad = (maxP - minP) * 0.1;
  minP -= pPad;
  maxP += pPad;
  const pSpan = maxP - minP;
  const yOfPrice = (p: number) => pTop + pHeight - ((p - minP) / pSpan) * pHeight;

  // Grid lines & right price labels
  for (let g = 0; g <= 4; g++) {
    const frac = g / 4;
    const py = Math.round(pTop + frac * pHeight);
    canvas.drawLine(pLeft + 1, py, pLeft + pWidth - 2, py, gridCol, 1, true);
    const val = maxP - frac * pSpan;
    canvas.drawText(pLeft + pWidth + 8, Math.max(pTop, py - 4), fmtChartPrice(val), textMuted, 1);
  }

  const slotW = pWidth / Math.max(1, n);
  const bodyW = Math.max(3, Math.min(10, Math.floor(slotW * 0.62)));
  const xOfIdx = (idx: number) => pLeft + (idx + 0.5) * slotW;

  // Candlesticks
  for (let i = 0; i < n; i++) {
    const c = viewCandles[i];
    const cx = Math.round(xOfIdx(i));
    const bull = c.close >= c.open;
    const col = bull ? green : red;
    const yH = yOfPrice(c.high);
    const yL = yOfPrice(c.low);
    const yO = yOfPrice(c.open);
    const yC = yOfPrice(c.close);
    canvas.drawLine(cx, yH, cx, yL, col, 1);
    const topY = Math.min(yO, yC);
    const rectH = Math.max(2, Math.abs(yC - yO));
    canvas.fillRect(cx - Math.floor(bodyW / 2), topY, bodyW, rectH, col);
  }

  // EMA 9 and EMA 21 lines
  for (let i = 1; i < n; i++) {
    const prev = viewCandles[i - 1];
    const cur = viewCandles[i];
    if (prev.emaFast !== null && cur.emaFast !== null) {
      canvas.drawLine(
        xOfIdx(i - 1),
        yOfPrice(prev.emaFast),
        xOfIdx(i),
        yOfPrice(cur.emaFast),
        cyan,
        2
      );
    }
    if (prev.emaSlow !== null && cur.emaSlow !== null) {
      canvas.drawLine(
        xOfIdx(i - 1),
        yOfPrice(prev.emaSlow),
        xOfIdx(i),
        yOfPrice(cur.emaSlow),
        amber,
        2
      );
    }
  }

  // Horizontal level helper
  const drawPriceLevel = (price: number | undefined, tag: string, col: Rgba) => {
    if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) return;
    const ly = Math.round(Math.max(pTop + 2, Math.min(pTop + pHeight - 2, yOfPrice(price))));
    canvas.drawLine(pLeft + 1, ly, pLeft + pWidth - 2, ly, col, 1, true);
    const tagTxt = `${tag} ${fmtChartPrice(price)}`;
    const tw = canvas.measureText(tagTxt, 1) + 8;
    canvas.fillRect(pLeft + pWidth + 4, ly - 6, Math.min(102, tw), 13, col);
    canvas.drawText(pLeft + pWidth + 8, ly - 3, tagTxt.slice(0, 15), [10, 15, 25, 255], 1);
  };

  drawPriceLevel(params.tpPrice, 'TP', green);
  drawPriceLevel(params.slPrice, 'SL', red);
  drawPriceLevel(params.entryPrice, 'IN', cyan);
  drawPriceLevel(params.exitPrice, 'OUT', [250, 204, 21, 255]);

  // Entry & Exit point markers
  const findNearestIdx = (ts?: number) => {
    if (!ts) return n - 1;
    let bestIdx = n - 1;
    let bestDiff = Infinity;
    for (let i = 0; i < n; i++) {
      const diff = Math.abs(viewCandles[i].ts - ts);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    return bestIdx;
  };

  if (typeof params.entryPrice === 'number' && params.entryPrice > 0) {
    const idx = findNearestIdx(params.entryTs);
    const mx = xOfIdx(idx);
    const my = yOfPrice(params.entryPrice);
    canvas.fillCircle(mx, my, 5, cyan);
    canvas.fillCircle(mx, my, 2, textLight);
  }
  if (typeof params.exitPrice === 'number' && params.exitPrice > 0) {
    const idx = findNearestIdx(params.exitTs);
    const mx = xOfIdx(idx);
    const my = yOfPrice(params.exitPrice);
    const win = (params.pnlUsdt ?? 0) >= 0;
    canvas.fillCircle(mx, my, 6, win ? green : red);
    canvas.fillCircle(mx, my, 2, textLight);
  }

  // Price Legend top-left inside price chart
  const lastC = viewCandles[n - 1];
  const ema9Str = lastC.emaFast !== null ? fmtChartPrice(lastC.emaFast) : '-';
  const ema21Str = lastC.emaSlow !== null ? fmtChartPrice(lastC.emaSlow) : '-';
  canvas.fillRect(pLeft + 8, pTop + 6, 360, 18, [11, 17, 27, 215]);
  canvas.drawText(pLeft + 14, pTop + 11, `PRICE ${fmtChartPrice(lastC.close)}`, textLight, 1);
  canvas.drawText(pLeft + 112, pTop + 11, `EMA9 ${ema9Str}`, cyan, 1);
  canvas.drawText(pLeft + 225, pTop + 11, `EMA21 ${ema21Str}`, amber, 1);

  // RSI Panel
  const rTop = 374;
  const rHeight = 122;
  canvas.fillRect(pLeft, rTop, pWidth, rHeight, panelBg);
  canvas.strokeRect(pLeft, rTop, pWidth, rHeight, borderCol);

  const yOfRsi = (r: number) => rTop + rHeight - (Math.max(0, Math.min(100, r)) / 100) * rHeight;
  const y70 = Math.round(yOfRsi(70));
  const y50 = Math.round(yOfRsi(50));
  const y30 = Math.round(yOfRsi(30));

  canvas.fillRect(pLeft + 1, rTop + 1, pWidth - 2, Math.max(1, y70 - rTop), [239, 68, 68, 24]);
  canvas.fillRect(
    pLeft + 1,
    y30,
    pWidth - 2,
    Math.max(1, rTop + rHeight - 1 - y30),
    [16, 185, 129, 24]
  );
  canvas.drawLine(pLeft + 1, y70, pLeft + pWidth - 2, y70, [239, 68, 68, 160], 1, true);
  canvas.drawLine(pLeft + 1, y50, pLeft + pWidth - 2, y50, gridCol, 1, true);
  canvas.drawLine(pLeft + 1, y30, pLeft + pWidth - 2, y30, [16, 185, 129, 160], 1, true);

  canvas.drawText(pLeft + pWidth + 8, y70 - 3, '70', red, 1);
  canvas.drawText(pLeft + pWidth + 8, y50 - 3, '50', textMuted, 1);
  canvas.drawText(pLeft + pWidth + 8, y30 - 3, '30', green, 1);

  for (let i = 1; i < n; i++) {
    const prevR = viewCandles[i - 1].rsi;
    const curR = viewCandles[i].rsi;
    if (prevR !== null && curR !== null) {
      canvas.drawLine(xOfIdx(i - 1), yOfRsi(prevR), xOfIdx(i), yOfRsi(curR), violet, 2);
    }
  }

  const lastRsi = lastC.rsi;
  if (lastRsi !== null) {
    canvas.fillCircle(xOfIdx(n - 1), yOfRsi(lastRsi), 4, violet);
    canvas.drawText(pLeft + 12, rTop + 8, `RSI(14): ${lastRsi.toFixed(1)}`, violet, 1);
  } else {
    canvas.drawText(pLeft + 12, rTop + 8, 'RSI(14): -', textMuted, 1);
  }

  // Time labels along bottom of RSI panel
  const tickIndices = [0, Math.floor(n * 0.25), Math.floor(n * 0.5), Math.floor(n * 0.75), n - 1];
  for (const idx of tickIndices) {
    const c = viewCandles[idx];
    if (!c) continue;
    const lbl = fmtUtcHhMm(c.ts);
    const tx = Math.max(pLeft, Math.min(pLeft + pWidth - 36, Math.round(xOfIdx(idx) - 14)));
    canvas.drawText(tx, rTop + rHeight + 6, lbl, textMuted, 1);
  }

  // Footer
  const footerParts: string[] = [];
  if (params.scoreLabel) footerParts.push(params.scoreLabel);
  if (params.entryPrice) footerParts.push(`IN ${fmtChartPrice(params.entryPrice)}`);
  if (params.exitPrice) footerParts.push(`OUT ${fmtChartPrice(params.exitPrice)}`);
  if (params.slPrice) footerParts.push(`SL ${fmtChartPrice(params.slPrice)}`);
  if (params.tpPrice) footerParts.push(`TP ${fmtChartPrice(params.tpPrice)}`);
  if (params.pnlUsdt !== undefined) {
    const sign = params.pnlUsdt >= 0 ? '+' : '';
    footerParts.push(`PNL ${sign}$${params.pnlUsdt.toFixed(2)}`);
  }
  const footerText = footerParts.join('  |  ') || `${params.symbol} LIVE SNAPSHOT`;
  canvas.drawText(20, H - 24, footerText.slice(0, 120), textLight, 1);

  return canvas.toPngBuffer();
}

export function renderBacktestChartPng(params: {
  symbol: string;
  timeframe: Timeframe;
  monthsLabel: string;
  startBalance: number;
  endBalance: number;
  winRatePct: number;
  totalTrades: number;
  equityCurve: number[];
}): Buffer {
  const W = 900;
  const H = 440;
  const bg: Rgba = [11, 17, 27, 255];
  const panelBg: Rgba = [15, 23, 36, 255];
  const borderCol: Rgba = [51, 65, 85, 255];
  const gridCol: Rgba = [30, 41, 59, 255];
  const textLight: Rgba = [241, 245, 249, 255];
  const textMuted: Rgba = [148, 163, 184, 255];
  const green: Rgba = [16, 185, 129, 255];
  const red: Rgba = [239, 68, 68, 255];

  const canvas = new PixelCanvas(W, H, bg);
  const netPct =
    params.startBalance > 0
      ? ((params.endBalance - params.startBalance) / params.startBalance) * 100
      : 0;
  const isProfit = params.endBalance >= params.startBalance;
  const lineCol = isProfit ? green : red;
  const areaCol: Rgba = isProfit ? [16, 185, 129, 40] : [239, 68, 68, 40];

  canvas.fillRect(0, 0, W, 48, [15, 23, 42, 255]);
  canvas.fillRect(0, 47, W, 1, borderCol);
  canvas.drawText(
    20,
    16,
    `BACKTEST ${params.symbol} ${params.timeframe.toUpperCase()} (${params.monthsLabel})`,
    textLight,
    2
  );
  const sign = netPct >= 0 ? '+' : '';
  const badgeTxt = `${sign}${netPct.toFixed(1)}%`;
  const bw = canvas.measureText(badgeTxt, 2) + 20;
  canvas.fillRect(W - bw - 18, 10, bw, 28, isProfit ? [6, 95, 70, 255] : [127, 29, 29, 255]);
  canvas.drawText(W - bw - 8, 17, badgeTxt, textLight, 2);

  const pLeft = 20;
  const pTop = 64;
  const pWidth = 770;
  const pHeight = 316;
  canvas.fillRect(pLeft, pTop, pWidth, pHeight, panelBg);
  canvas.strokeRect(pLeft, pTop, pWidth, pHeight, borderCol);

  const curve = params.equityCurve.length > 1 ? params.equityCurve : [params.startBalance, params.endBalance];
  let minE = Math.min(...curve, params.startBalance);
  let maxE = Math.max(...curve, params.startBalance);
  if (maxE <= minE) {
    minE = params.startBalance * 0.95;
    maxE = params.startBalance * 1.05;
  }
  const pad = (maxE - minE) * 0.12;
  minE -= pad;
  maxE += pad;
  const span = maxE - minE;
  const yOf = (v: number) => pTop + pHeight - ((v - minE) / span) * pHeight;

  for (let g = 0; g <= 4; g++) {
    const frac = g / 4;
    const py = Math.round(pTop + frac * pHeight);
    canvas.drawLine(pLeft + 1, py, pLeft + pWidth - 2, py, gridCol, 1, true);
    const val = maxE - frac * span;
    canvas.drawText(pLeft + pWidth + 8, Math.max(pTop, py - 4), `$${val.toFixed(2)}`, textMuted, 1);
  }

  // Starting balance reference line
  const yStart = Math.round(yOf(params.startBalance));
  canvas.drawLine(pLeft + 1, yStart, pLeft + pWidth - 2, yStart, [148, 163, 184, 150], 1, true);

  const ptsCount = curve.length;
  for (let i = 1; i < ptsCount; i++) {
    const x0 = pLeft + ((i - 1) / (ptsCount - 1)) * (pWidth - 4) + 2;
    const x1 = pLeft + (i / (ptsCount - 1)) * (pWidth - 4) + 2;
    const y0 = yOf(curve[i - 1]);
    const y1 = yOf(curve[i]);
    const stepX = Math.max(1, Math.round(x1 - x0));
    for (let sx = 0; sx <= stepX; sx++) {
      const sy = Math.round(y0 + ((y1 - y0) * sx) / stepX);
      const bottom = pTop + pHeight - 1;
      if (bottom > sy) {
        canvas.fillRect(Math.round(x0) + sx, sy, 1, bottom - sy, areaCol);
      }
    }
    canvas.drawLine(x0, y0, x1, y1, lineCol, 2);
  }

  canvas.drawText(
    20,
    H - 30,
    `TRADES: ${params.totalTrades}  |  WIN RATE: ${params.winRatePct.toFixed(1)}%  |  START: $${params.startBalance.toFixed(2)}  ->  END: $${params.endBalance.toFixed(2)}`,
    textLight,
    1
  );

  return canvas.toPngBuffer();
}
