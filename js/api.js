/**
 * Live data sources & caching layer:
 * - On-chain Ethereum transfers (Proxy -> Etherscan -> Blockscout zero-key fallback)
 * - Live & historical prices (CoinGecko + DexScreener fallback)
 * - Daily USD -> INR FX rate (open.er-api.com + frankfurter fallback)
 */

import { getCache, setCache } from './db.js';

const FX_TTL_MS = 24 * 60 * 60 * 1000;
const PRICE_TTL_MS = 30 * 1000;
const TX_TTL_MS = 5 * 60 * 1000;
const CHART_TTL_MS = 15 * 60 * 1000;

async function fetchJson(url, timeoutMs = 12000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchUsdToInr() {
  const cached = await getCache('fx_usd_inr');
  if (cached && Date.now() - cached.updatedAt < FX_TTL_MS) {
    return cached.value;
  }
  try {
    const data = await fetchJson('https://open.er-api.com/v6/latest/USD');
    const rate = data?.rates?.INR;
    if (rate && Number.isFinite(rate)) {
      await setCache('fx_usd_inr', rate);
      return rate;
    }
  } catch (_) {
    // Fallback to Frankfurter
    try {
      const data = await fetchJson('https://api.frankfurter.app/latest?from=USD&to=INR');
      const rate = data?.rates?.INR;
      if (rate && Number.isFinite(rate)) {
        await setCache('fx_usd_inr', rate);
        return rate;
      }
    } catch (_) {}
  }
  return cached?.value || 85.0;
}

function buildExplorerUrl(proxyUrl, etherscanKey, params) {
  const qs = new URLSearchParams(params);
  if (proxyUrl) {
    const base = proxyUrl.replace(/\/$/, '');
    return `${base}/etherscan?${qs.toString()}`;
  }
  if (etherscanKey) {
    qs.set('apikey', etherscanKey);
    return `https://api.etherscan.io/v2/api?chainid=1&${qs.toString()}`;
  }
  // Zero-key public fallback via Blockscout Ethereum Mainnet
  return `https://eth.blockscout.com/api?${qs.toString()}`;
}

export async function fetchWalletTransfers(address, settings, { force = false } = {}) {
  const cacheKey = `txs_${address.toLowerCase()}`;
  const cached = await getCache(cacheKey);
  if (!force && cached && Date.now() - cached.updatedAt < TX_TTL_MS) {
    return cached.value;
  }

  const proxyUrl = settings?.proxyUrl?.trim();
  const apiKey = settings?.etherscanKey?.trim();

  const tokenUrl = buildExplorerUrl(proxyUrl, apiKey, {
    module: 'account',
    action: 'tokentx',
    address,
    startblock: '0',
    endblock: '99999999',
    sort: 'asc'
  });

  const ethUrl = buildExplorerUrl(proxyUrl, apiKey, {
    module: 'account',
    action: 'txlist',
    address,
    startblock: '0',
    endblock: '99999999',
    sort: 'asc'
  });

  try {
    const [tokenRes, ethRes] = await Promise.all([
      fetchJson(tokenUrl),
      fetchJson(ethUrl)
    ]);

    const tokentx = Array.isArray(tokenRes?.result) ? tokenRes.result : [];
    const txlist = Array.isArray(ethRes?.result) ? ethRes.result : [];
    const payload = { tokentx, txlist };
    await setCache(cacheKey, payload);
    return payload;
  } catch (err) {
    if (cached?.value) return cached.value;
    throw err;
  }
}

export async function fetchLivePrices({ contracts = [], includeEth = true, proxyUrl = '' }) {
  const cleanContracts = [...new Set(contracts.map((c) => c.toLowerCase()).filter(Boolean))];
  const cacheKey = `prices_v2_${cleanContracts.join(',')}`;
  const cached = await getCache(cacheKey);
  if (cached && cached.value?.btc && Date.now() - cached.updatedAt < PRICE_TTL_MS) {
    return cached.value;
  }

  const base = proxyUrl ? proxyUrl.replace(/\/$/, '') + '/coingecko' : 'https://api.coingecko.com/api/v3';
  const prices = {}; // key: 'eth' or contractAddress -> { usd, change24h, logo, name }

  // 0. Fast 1-request Binance 24h ticker for user's core tokens + BTC + ETH (zero CORS / zero rate-limit)
  const BINANCE_MAP = {
    COTIUSDT: '0xddb3422497e61e13543bea06989c0789117555c5',
    WLDUSDT: '0x163f8c2467924be0ae7b5347228cabf260318753',
    SYRUPUSDT: '0x643c4e15d7d62ad0abec4a9bd4b001aa3ef52d66',
    WUSDT: '0xb0ffa8000886e57f86dd5264b9582b2ad87b2b91',
    RLCUSDT: '0x607f4c5bb672230e8672085532f7e901544a7375',
    BTCUSDT: 'btc',
    ETHUSDT: 'eth'
  };
  try {
    const syms = encodeURIComponent(JSON.stringify(Object.keys(BINANCE_MAP)));
    const tickers = await fetchJson(`https://api.binance.com/api/v3/ticker/24hr?symbols=${syms}`);
    if (Array.isArray(tickers)) {
      for (const t of tickers) {
        const key = BINANCE_MAP[t.symbol];
        if (key && Number(t.lastPrice) > 0) {
          prices[key] = {
            usd: Number(t.lastPrice),
            change24h: Number(t.priceChangePercent || 0)
          };
        }
      }
    }
  } catch (_) {}

  // 1. ETH & BTC benchmark fallback if Binance missed any
  if (includeEth && (!prices.eth || !prices.btc)) {
    try {
      const ethData = await fetchJson(`${base}/simple/price?ids=ethereum,bitcoin&vs_currencies=usd&include_24hr_change=true`);
      if (ethData?.ethereum?.usd) {
        prices.eth = {
          usd: ethData.ethereum.usd,
          change24h: ethData.ethereum.usd_24h_change ?? 0,
          logo: 'https://assets.coingecko.com/coins/images/279/small/ethereum.png'
        };
      }
      if (ethData?.bitcoin?.usd) {
        prices.btc = {
          usd: ethData.bitcoin.usd,
          change24h: ethData.bitcoin.usd_24h_change ?? 0
        };
      }
    } catch (_) {}

    // Fallback for BTC via Binance public ticker if CoinGecko rate-limited
    if (!prices.btc) {
      try {
        const b = await fetchJson('https://api.binance.com/api/v3/ticker/24hr?symbol=BTCUSDT');
        if (b?.lastPrice) {
          prices.btc = {
            usd: Number(b.lastPrice),
            change24h: Number(b.priceChangePercent || 0)
          };
        }
      } catch (_) {}
    }
  }

  // 2. ERC-20 token prices via CoinGecko contract endpoint (chunked by 40)
  for (let i = 0; i < cleanContracts.length; i += 40) {
    const chunk = cleanContracts.slice(i, i + 40);
    try {
      const url = `${base}/simple/token_price/ethereum?contract_addresses=${chunk.join(',')}&vs_currencies=usd&include_24hr_change=true`;
      const data = await fetchJson(url);
      for (const addr of chunk) {
        const entry = data?.[addr];
        if (entry?.usd) {
          prices[addr] = {
            usd: entry.usd,
            change24h: entry.usd_24h_change ?? 0
          };
        }
      }
    } catch (_) {}
  }

  // 3. DexScreener fallback for tokens missing on CoinGecko
  const missing = cleanContracts.filter((c) => !prices[c]);
  for (let i = 0; i < missing.length; i += 25) {
    const chunk = missing.slice(i, i + 25);
    try {
      const ds = await fetchJson(`https://api.dexscreener.com/latest/dex/tokens/${chunk.join(',')}`);
      const pairs = Array.isArray(ds?.pairs) ? ds.pairs : [];
      for (const addr of chunk) {
        const ethPairs = pairs.filter(
          (p) => p.chainId === 'ethereum' && p.baseToken?.address?.toLowerCase() === addr && Number(p.priceUsd) > 0
        );
        if (ethPairs.length) {
          ethPairs.sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0));
          const best = ethPairs[0];
          prices[addr] = {
            usd: Number(best.priceUsd),
            change24h: Number(best.priceChange?.h24 ?? 0),
            logo: best.info?.imageUrl || '',
            dexOnly: true
          };
        }
      }
    } catch (_) {}
  }

  if (Object.keys(prices).length > 0) {
    await setCache(cacheKey, prices);
    return prices;
  }
  return cached?.value || prices;
}

export async function fetchTokenHistory(tokenKey, days = '365', proxyUrl = '', symbol = '', interval = '1d') {
  const safeDays = days === 'max' ? '365' : String(days);
  const key = `chart_v2_${tokenKey}_${interval}_${safeDays}`;
  const cached = await getCache(key);
  if (cached && Date.now() - cached.updatedAt < (interval === '1h' ? 5 * 60 * 1000 : CHART_TTL_MS)) {
    return cached.value;
  }

  // 1. Fast, CORS-friendly Binance klines (1h for 1D/1W, 1d for 1M+)
  if (symbol) {
    try {
      const binSym = `${symbol.toUpperCase()}USDT`;
      const limit = interval === '1h' ? 168 : 365;
      const klines = await fetchJson(
        `https://api.binance.com/api/v3/klines?symbol=${encodeURIComponent(binSym)}&interval=${interval}&limit=${limit}`
      );
      if (Array.isArray(klines) && klines.length) {
        const pts = klines.map((k) => ({
          time: Math.floor(k[0] / 1000),
          usd: Number(k[4])
        })).filter((p) => p.usd > 0);
        if (pts.length) {
          await setCache(key, pts);
          return pts;
        }
      }
    } catch (_) {}
  }

  // 2. CoinGecko fallback
  const base = proxyUrl ? proxyUrl.replace(/\/$/, '') + '/coingecko' : 'https://api.coingecko.com/api/v3';
  const cgDays = interval === '1h' ? '7' : safeDays;
  const url =
    tokenKey === 'eth'
      ? `${base}/coins/ethereum/market_chart?vs_currency=usd&days=${cgDays}`
      : tokenKey === 'btc'
        ? `${base}/coins/bitcoin/market_chart?vs_currency=usd&days=${cgDays}`
        : `${base}/coins/ethereum/contract/${tokenKey}/market_chart?vs_currency=usd&days=${cgDays}`;

  try {
    const data = await fetchJson(url);
    const pts = (data?.prices || []).map(([ts, price]) => ({
      time: Math.floor(ts / 1000),
      usd: price
    }));
    if (pts.length) {
      await setCache(key, pts);
      return pts;
    }
  } catch (_) {}

  return cached?.value || [];
}

  // 4. Lookup historical USD price at a specific timestamp using cached or fetched market_chart.
export async function fetchBinanceTempPrices(items = []) {
  const out = {}; // symbol -> { usd, change24h }
  if (!items.length) return out;

  // Spot symbols on Binance
  const spotSyms = items
    .filter((i) => i.kind === 'spot' && i.symbol !== 'USDT')
    .map((i) => `${i.symbol.toUpperCase()}USDT`);

  if (spotSyms.length) {
    try {
      const qs = encodeURIComponent(JSON.stringify(spotSyms));
      const data = await fetchJson(`https://api.binance.com/api/v3/ticker/24hr?symbols=${qs}`, 6000);
      if (Array.isArray(data)) {
        for (const t of data) {
          const baseSym = t.symbol.replace(/USDT$/, '');
          if (Number(t.lastPrice) > 0) {
            out[baseSym] = { usd: Number(t.lastPrice), change24h: Number(t.priceChangePercent || 0) };
          }
        }
      }
    } catch (_) {}
  }

  // Futures & Alpha symbols: try Binance Futures public endpoint first, then DexScreener search
  const otherItems = items.filter((i) => i.kind !== 'spot');
  await Promise.allSettled(
    otherItems.map(async (item) => {
      const sym = item.symbol.toUpperCase();
      if (item.kind === 'futures') {
        try {
          const f = await fetchJson(`https://fapi.binance.com/fapi/v1/ticker/24hr?symbol=${encodeURIComponent(sym)}`, 4000);
          if (Number(f?.lastPrice) > 0) {
            out[sym] = { usd: Number(f.lastPrice), change24h: Number(f.priceChangePercent || 0) };
            return;
          }
        } catch (_) {}
      }
      // DexScreener fallback by base symbol
      const querySym = sym.replace(/USDT$/, '');
      try {
        const ds = await fetchJson(`https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(querySym)}`, 6000);
        const refPrice = item.lastUsd || item.entryUsd || 0;
        const pairs = (ds?.pairs || []).filter((p) => {
          if (p.baseToken?.symbol?.toUpperCase() !== querySym) return false;
          const px = Number(p.priceUsd);
          if (!(px > 0)) return false;
          // For Alpha tokens, require exact name match AND tight range to avoid copycat pools
          if (item.kind === 'alpha') {
            const bName = (p.baseToken?.name || '').toLowerCase();
            if (querySym === 'VELVET' && !bName.includes('velvet')) return false;
            if (querySym === 'GUA' && !bName.includes('superfortune')) return false;
            if (refPrice > 0 && (px < refPrice * 0.8 || px > refPrice * 1.15)) return false;
          } else if (refPrice > 0 && (px < refPrice * 0.25 || px > refPrice * 4)) {
            return false;
          }
          return true;
        });
        if (pairs.length) {
          pairs.sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0));
          out[sym] = {
            usd: Number(pairs[0].priceUsd),
            change24h: Number(pairs[0].priceChange?.h24 ?? item.change24h ?? 0)
          };
        }
      } catch (_) {}
    })
  );

  out.USDT = { usd: 1, change24h: 0 };
  return out;
}

/**
 * Lookup historical USD price at a specific timestamp using cached or fetched market_chart.
 */
export async function lookupHistoricalUsd(tokenKey, timestampMs, proxyUrl = '', symbol = '') {
  const pts = await fetchTokenHistory(tokenKey, '365', proxyUrl, symbol);
  if (!pts.length) return null;
  const targetSec = Math.floor(timestampMs / 1000);
  let best = pts[0];
  let bestDiff = Math.abs(pts[0].time - targetSec);
  for (const p of pts) {
    const diff = Math.abs(p.time - targetSec);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = p;
    }
  }
  return bestDiff <= 14 * 86400 ? best.usd : null;
}
