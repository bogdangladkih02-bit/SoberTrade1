export type MarketCategory = 'crypto' | 'fx' | 'commodities' | 'stocks';

export type FeedSource = 'spot' | 'bybit' | 'testnet';

export type MarketDataOrigin =
  | 'binance-spot'
  | 'binance-testnet'
  | 'bybit-spot'
  | 'bybit-linear'
  | 'yahoo';

export interface MarketInstrument {
  symbol: string;
  label: string;
  category: MarketCategory;
  quoteUnit: string;
  priceDecimals?: number;
  binanceSymbol?: string;
  bybitSymbol?: string;
  bybitCategory?: 'spot' | 'linear';
  yahooSymbol?: string;
  aliases?: string[];
}

export const MARKET_INSTRUMENTS: MarketInstrument[] = [
  // Криптовалюта
  {
    symbol: 'BTC/USDT',
    label: 'Bitcoin',
    category: 'crypto',
    quoteUnit: 'USDT',
    binanceSymbol: 'BTCUSDT',
    bybitSymbol: 'BTCUSDT',
    bybitCategory: 'spot',
  },
  {
    symbol: 'ETH/USDT',
    label: 'Ethereum',
    category: 'crypto',
    quoteUnit: 'USDT',
    binanceSymbol: 'ETHUSDT',
    bybitSymbol: 'ETHUSDT',
    bybitCategory: 'spot',
  },
  {
    symbol: 'BNB/USDT',
    label: 'BNB',
    category: 'crypto',
    quoteUnit: 'USDT',
    binanceSymbol: 'BNBUSDT',
    bybitSymbol: 'BNBUSDT',
    bybitCategory: 'spot',
  },
  {
    symbol: 'SOL/USDT',
    label: 'Solana',
    category: 'crypto',
    quoteUnit: 'USDT',
    binanceSymbol: 'SOLUSDT',
    bybitSymbol: 'SOLUSDT',
    bybitCategory: 'spot',
  },
  {
    symbol: 'TON/USDT',
    label: 'Toncoin',
    category: 'crypto',
    quoteUnit: 'USDT',
    binanceSymbol: 'TONUSDT',
  },
  {
    symbol: 'XRP/USDT',
    label: 'Ripple',
    category: 'crypto',
    quoteUnit: 'USDT',
    binanceSymbol: 'XRPUSDT',
    bybitSymbol: 'XRPUSDT',
    bybitCategory: 'spot',
  },
  {
    symbol: 'SUI/USDT',
    label: 'Sui',
    category: 'crypto',
    quoteUnit: 'USDT',
    binanceSymbol: 'SUIUSDT',
    bybitSymbol: 'SUIUSDT',
    bybitCategory: 'spot',
  },
  {
    symbol: 'DOGE/USDT',
    label: 'Dogecoin',
    category: 'crypto',
    quoteUnit: 'USDT',
    binanceSymbol: 'DOGEUSDT',
    bybitSymbol: 'DOGEUSDT',
    bybitCategory: 'spot',
  },
  {
    symbol: 'ADA/USDT',
    label: 'Cardano',
    category: 'crypto',
    quoteUnit: 'USDT',
    binanceSymbol: 'ADAUSDT',
    bybitSymbol: 'ADAUSDT',
    bybitCategory: 'spot',
  },
  {
    symbol: 'AVAX/USDT',
    label: 'Avalanche',
    category: 'crypto',
    quoteUnit: 'USDT',
    binanceSymbol: 'AVAXUSDT',
    bybitSymbol: 'AVAXUSDT',
    bybitCategory: 'spot',
  },
  {
    symbol: 'LINK/USDT',
    label: 'Chainlink',
    category: 'crypto',
    quoteUnit: 'USDT',
    binanceSymbol: 'LINKUSDT',
    bybitSymbol: 'LINKUSDT',
    bybitCategory: 'spot',
  },

  // Валютные пары (Forex)
  {
    symbol: 'EUR/USD',
    label: 'Евро / Доллар',
    category: 'fx',
    quoteUnit: 'USD',
    priceDecimals: 5,
    bybitSymbol: 'EURUSDUSDT',
    bybitCategory: 'linear',
    yahooSymbol: 'EURUSD=X',
  },
  {
    symbol: 'GBP/USD',
    label: 'Фунт / Доллар',
    category: 'fx',
    quoteUnit: 'USD',
    priceDecimals: 5,
    bybitSymbol: 'GBPUSDUSDT',
    bybitCategory: 'linear',
    yahooSymbol: 'GBPUSD=X',
  },
  {
    symbol: 'USD/JPY',
    label: 'Доллар / Иена',
    category: 'fx',
    quoteUnit: 'JPY',
    priceDecimals: 3,
    bybitSymbol: 'USDJPYUSDT',
    bybitCategory: 'linear',
    yahooSymbol: 'USDJPY=X',
  },
  {
    symbol: 'USD/CHF',
    label: 'Доллар / Франк',
    category: 'fx',
    quoteUnit: 'CHF',
    priceDecimals: 5,
    yahooSymbol: 'USDCHF=X',
  },
  {
    symbol: 'AUD/USD',
    label: 'Австр. доллар / USD',
    category: 'fx',
    quoteUnit: 'USD',
    priceDecimals: 5,
    yahooSymbol: 'AUDUSD=X',
  },
  {
    symbol: 'USD/CAD',
    label: 'Доллар / Кан. доллар',
    category: 'fx',
    quoteUnit: 'CAD',
    priceDecimals: 5,
    yahooSymbol: 'USDCAD=X',
  },
  {
    symbol: 'NZD/USD',
    label: 'Новозел. доллар / USD',
    category: 'fx',
    quoteUnit: 'USD',
    priceDecimals: 5,
    yahooSymbol: 'NZDUSD=X',
  },
  {
    symbol: 'EUR/GBP',
    label: 'Евро / Фунт',
    category: 'fx',
    quoteUnit: 'GBP',
    priceDecimals: 5,
    yahooSymbol: 'EURGBP=X',
  },
  {
    symbol: 'EUR/JPY',
    label: 'Евро / Иена',
    category: 'fx',
    quoteUnit: 'JPY',
    priceDecimals: 3,
    yahooSymbol: 'EURJPY=X',
  },
  {
    symbol: 'GBP/JPY',
    label: 'Фунт / Иена',
    category: 'fx',
    quoteUnit: 'JPY',
    priceDecimals: 3,
    yahooSymbol: 'GBPJPY=X',
  },
  {
    symbol: 'EUR/RUB',
    label: 'Евро / Рубль',
    category: 'fx',
    quoteUnit: 'RUB',
    priceDecimals: 3,
    yahooSymbol: 'EURRUB=X',
    aliases: ['EURRUB'],
  },
  {
    symbol: 'AUD/NZD',
    label: 'Австр. / Новозел. доллар',
    category: 'fx',
    quoteUnit: 'NZD',
    priceDecimals: 5,
    yahooSymbol: 'AUDNZD=X',
    aliases: ['AUDNZD'],
  },
  {
    symbol: 'EUR/TRY',
    label: 'Евро / Турецкая лира',
    category: 'fx',
    quoteUnit: 'TRY',
    priceDecimals: 4,
    yahooSymbol: 'EURTRY=X',
    aliases: ['EURTRY'],
  },
  {
    symbol: 'QAR/CNY',
    label: 'Катар. риал / Юань',
    category: 'fx',
    quoteUnit: 'CNY',
    priceDecimals: 4,
    yahooSymbol: 'QARCNY=X',
    aliases: ['QARCNY'],
  },
  {
    symbol: 'UAH/USD',
    label: 'Гривна / Доллар',
    category: 'fx',
    quoteUnit: 'USD',
    priceDecimals: 5,
    yahooSymbol: 'UAHUSD=X',
    aliases: ['UAHUSD'],
  },

  // Металлы и сырьё
  {
    symbol: 'XAU/USD',
    label: 'Золото (Gold)',
    category: 'commodities',
    quoteUnit: 'USD',
    priceDecimals: 2,
    bybitSymbol: 'XAUUSDT',
    bybitCategory: 'linear',
    yahooSymbol: 'GC=F',
    aliases: ['GOLD', 'XAU', 'ЗОЛОТО'],
  },
  {
    symbol: 'XAG/USD',
    label: 'Серебро (Silver)',
    category: 'commodities',
    quoteUnit: 'USD',
    priceDecimals: 2,
    bybitSymbol: 'XAGUSDT',
    bybitCategory: 'linear',
    yahooSymbol: 'SI=F',
    aliases: ['SILVER', 'XAG', 'СЕРЕБРО'],
  },
  {
    symbol: 'XPT/USD',
    label: 'Платина (Platinum)',
    category: 'commodities',
    quoteUnit: 'USD',
    priceDecimals: 2,
    yahooSymbol: 'PL=F',
    aliases: ['PLATINUM', 'XPT', 'ПЛАТИНА'],
  },
  {
    symbol: 'XPD/USD',
    label: 'Палладий (Palladium)',
    category: 'commodities',
    quoteUnit: 'USD',
    priceDecimals: 2,
    yahooSymbol: 'PA=F',
    aliases: ['PALLADIUM', 'XPD', 'ПАЛЛАДИЙ'],
  },
  {
    symbol: 'BRENT',
    label: 'Нефть Brent',
    category: 'commodities',
    quoteUnit: 'USD',
    priceDecimals: 2,
    yahooSymbol: 'BZ=F',
    aliases: ['BRENT', 'OIL', 'UKOIL', 'НЕФТЬ'],
  },
  {
    symbol: 'NG/USD',
    label: 'Природный газ',
    category: 'commodities',
    quoteUnit: 'USD',
    priceDecimals: 3,
    yahooSymbol: 'NG=F',
    aliases: ['GAS', 'NATGAS', 'NATURALGAS', 'NG', 'ГАЗ'],
  },

  // Акции и ETF (Bybit)
  {
    symbol: 'AAPL',
    label: 'Apple',
    category: 'stocks',
    quoteUnit: 'USD',
    priceDecimals: 2,
    bybitSymbol: 'AAPLUSDT',
    bybitCategory: 'linear',
  },
  {
    symbol: 'TSLA',
    label: 'Tesla',
    category: 'stocks',
    quoteUnit: 'USD',
    priceDecimals: 2,
    bybitSymbol: 'TSLAUSDT',
    bybitCategory: 'linear',
  },
  {
    symbol: 'NVDA',
    label: 'NVIDIA',
    category: 'stocks',
    quoteUnit: 'USD',
    priceDecimals: 2,
    bybitSymbol: 'NVDAUSDT',
    bybitCategory: 'linear',
  },
  {
    symbol: 'MSFT',
    label: 'Microsoft',
    category: 'stocks',
    quoteUnit: 'USD',
    priceDecimals: 2,
    bybitSymbol: 'MSFTUSDT',
    bybitCategory: 'linear',
  },
  {
    symbol: 'AMZN',
    label: 'Amazon',
    category: 'stocks',
    quoteUnit: 'USD',
    priceDecimals: 2,
    bybitSymbol: 'AMZNUSDT',
    bybitCategory: 'linear',
  },
  {
    symbol: 'GOOGL',
    label: 'Alphabet',
    category: 'stocks',
    quoteUnit: 'USD',
    priceDecimals: 2,
    bybitSymbol: 'GOOGLUSDT',
    bybitCategory: 'linear',
  },
  {
    symbol: 'META',
    label: 'Meta',
    category: 'stocks',
    quoteUnit: 'USD',
    priceDecimals: 2,
    bybitSymbol: 'METAUSDT',
    bybitCategory: 'linear',
  },
  {
    symbol: 'COIN',
    label: 'Coinbase',
    category: 'stocks',
    quoteUnit: 'USD',
    priceDecimals: 2,
    bybitSymbol: 'COINUSDT',
    bybitCategory: 'linear',
  },
  {
    symbol: 'SPY',
    label: 'S&P 500 ETF',
    category: 'stocks',
    quoteUnit: 'USD',
    priceDecimals: 2,
    bybitSymbol: 'SPYUSDT',
    bybitCategory: 'linear',
  },
  {
    symbol: 'QQQ',
    label: 'Nasdaq 100',
    category: 'stocks',
    quoteUnit: 'USD',
    priceDecimals: 2,
    bybitSymbol: 'QQQUSDT',
    bybitCategory: 'linear',
  },
];

export const INSTRUMENT_MAP = new Map<string, MarketInstrument>(
  MARKET_INSTRUMENTS.map((item) => [item.symbol, item])
);

export function getInstrument(symbol: string): MarketInstrument | undefined {
  return INSTRUMENT_MAP.get(symbol);
}

export function getInstrumentsByCategory(category: MarketCategory): MarketInstrument[] {
  return MARKET_INSTRUMENTS.filter((item) => item.category === category);
}
