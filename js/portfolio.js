/**
 * Portfolio engine:
 * - Reconciles on-chain transfers into Lots (preserving manual edits & hidden flags)
 * - Estimates swap buy prices (ETH/WETH/USDT/USDC out vs token in)
 * - Aggregates Positions with weighted-average buy price, 20x target, and drawdowns
 * - Computes portfolio history & period stats for 1D/1W/1M/3M/6M/1Y/Since Buy/All
 */

const STABLES = new Set([
  '0xdac17f958d2ee523a2206206994597c13d831ec7', // USDT
  '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', // USDC
  '0x6b175474e89094c44da98b954eedeac495271d0f'  // DAI
]);

const WETH = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';

// Verified Binance Spot Limit/Buy fill prices (2026-12-04) for the user's wallet
export const VERIFIED_BUY_PRICES_USD = {
  WLD: 0.229,
  W: 0.00867,
  COTI: 0.00723,
  SYRUP: 0.0705,
  RLC: 0.294
};

// Instant baseline seed for fresh devices (iPhone Safari, etc.) when explorer APIs rate-limit
export const BASELINE_WALLET_LOTS = [
  {
    id: 'seed_coti_2026_12',
    source: 'onchain',
    wallet: '0x35D8a5C54471AA3bebc6502166435FBb8C88c664',
    tokenKey: '0xddb3422497e61e13543bea06989c0789117555c5',
    symbol: 'COTI',
    name: 'COTI',
    contractAddress: '0xddb3422497e61e13543bea06989c0789117555c5',
    timestamp: new Date('2026-12-04T17:54:25+05:30').getTime(),
    qty: 594983.020441,
    buyPriceUSD: 0.00723,
    buyPriceINR: null,
    needsPrice: false,
    edited: false,
    hidden: false,
    note: 'Binance Spot Buy ($0.00723)'
  },
  {
    id: 'seed_wld_2026_12',
    source: 'onchain',
    wallet: '0x35D8a5C54471AA3bebc6502166435FBb8C88c664',
    tokenKey: '0x163f8c2467924be0ae7b5347228cabf260318753',
    symbol: 'WLD',
    name: 'Worldcoin',
    contractAddress: '0x163f8c2467924be0ae7b5347228cabf260318753',
    timestamp: new Date('2026-12-04T17:55:47+05:30').getTime(),
    qty: 13215.0483,
    buyPriceUSD: 0.229,
    buyPriceINR: null,
    needsPrice: false,
    edited: false,
    hidden: false,
    note: 'Binance Spot Buy ($0.229)'
  },
  {
    id: 'seed_syrup_2026_12',
    source: 'onchain',
    wallet: '0x35D8a5C54471AA3bebc6502166435FBb8C88c664',
    tokenKey: '0x643c4e15d7d62ad0abec4a9bd4b001aa3ef52d66',
    symbol: 'SYRUP',
    name: 'Maple Finance',
    contractAddress: '0x643c4e15d7d62ad0abec4a9bd4b001aa3ef52d66',
    timestamp: new Date('2026-12-04T18:12:51+05:30').getTime(),
    qty: 38306.869161,
    buyPriceUSD: 0.0705,
    buyPriceINR: null,
    needsPrice: false,
    edited: false,
    hidden: false,
    note: 'Binance Spot Buy ($0.0705)'
  },
  {
    id: 'seed_w_2026_12',
    source: 'onchain',
    wallet: '0x35D8a5C54471AA3bebc6502166435FBb8C88c664',
    tokenKey: '0xb0ffa8000886e57f86dd5264b9582b2ad87b2b91',
    symbol: 'W',
    name: 'Wormhole',
    contractAddress: '0xb0ffa8000886e57f86dd5264b9582b2ad87b2b91',
    timestamp: new Date('2026-12-04T17:54:51+05:30').getTime(),
    qty: 309524.6754,
    buyPriceUSD: 0.00867,
    buyPriceINR: null,
    needsPrice: false,
    edited: false,
    hidden: false,
    note: 'Binance Spot Buy ($0.00867)'
  },
  {
    id: 'seed_rlc_2026_12',
    source: 'onchain',
    wallet: '0x35D8a5C54471AA3bebc6502166435FBb8C88c664',
    tokenKey: '0x607f4c5bb672230e8672085532f7e901544a7375',
    symbol: 'RLC',
    name: 'iExec RLC',
    contractAddress: '0x607f4c5bb672230e8672085532f7e901544a7375',
    timestamp: new Date('2026-12-04T20:43:34+05:30').getTime(),
    qty: 7295.117357,
    buyPriceUSD: 0.294,
    buyPriceINR: null,
    needsPrice: false,
    edited: false,
    hidden: false,
    note: 'Binance Spot Buy ($0.294)'
  }
];

export const RANGES = [
  { id: '1D', label: '1D', seconds: 86400 },
  { id: '1W', label: '1W', seconds: 7 * 86400 },
  { id: '1M', label: '1M', seconds: 30 * 86400 },
  { id: '3M', label: '3M', seconds: 90 * 86400 },
  { id: '6M', label: '6M', seconds: 180 * 86400 },
  { id: '1Y', label: '1Y', seconds: 365 * 86400 },
  { id: 'SINCE_BUY', label: 'Since Buy', seconds: null },
  { id: 'ALL', label: 'All', seconds: null }
];

function toUnits(rawValue, decimals) {
  const d = Number(decimals ?? 18);
  const num = Number(rawValue || 0);
  if (!Number.isFinite(num) || num === 0) return 0;
  return num / Math.pow(10, d);
}

/**
 * Parse raw Etherscan/Blockscout tokentx & txlist into on-chain lots and net balances.
 */
export function parseOnChainLots(walletAddress, { tokentx = [], txlist = [] }, { ethUsd = 0, fxRate = 85 } = {}) {
  const wallet = walletAddress.toLowerCase();
  const lots = [];
  const balances = new Map(); // tokenKey -> { tokenKey, symbol, name, contractAddress, decimals, qty }

  // Index outgoing ETH and stable/WETH transfers by txHash for swap cost estimation
  const ethOutByTx = new Map();
  for (const tx of txlist) {
    if (tx.isError === '1') continue;
    const from = (tx.from || '').toLowerCase();
    const to = (tx.to || '').toLowerCase();
    const qty = toUnits(tx.value, 18);
    if (qty <= 0) continue;

    if (from === wallet) {
      ethOutByTx.set(tx.hash, (ethOutByTx.get(tx.hash) || 0) + qty);
      const cur = balances.get('eth') || { tokenKey: 'eth', symbol: 'ETH', name: 'Ethereum', contractAddress: '', decimals: 18, qty: 0 };
      cur.qty -= qty;
      balances.set('eth', cur);
    }
    if (to === wallet) {
      const cur = balances.get('eth') || { tokenKey: 'eth', symbol: 'ETH', name: 'Ethereum', contractAddress: '', decimals: 18, qty: 0 };
      cur.qty += qty;
      balances.set('eth', cur);

      const ts = Number(tx.timeStamp || 0) * 1000;
      lots.push({
        id: `onchain_eth_${tx.hash}_${tx.nonce || 0}`,
        source: 'onchain',
        wallet: walletAddress,
        tokenKey: 'eth',
        symbol: 'ETH',
        name: 'Ethereum',
        contractAddress: '',
        txHash: tx.hash,
        timestamp: ts,
        qty,
        buyPriceUSD: null,
        buyPriceINR: null,
        needsPrice: true,
        edited: false,
        hidden: false,
        note: 'On-chain ETH transfer'
      });
    }
  }

  // Group ERC-20 transfers by txHash to detect swaps
  const erc20OutUsdByTx = new Map();
  const erc20OutWethByTx = new Map();

  for (const t of tokentx) {
    const from = (t.from || '').toLowerCase();
    const to = (t.to || '').toLowerCase();
    const contract = (t.contractAddress || '').toLowerCase();
    if (!contract) continue;
    const qty = toUnits(t.value, t.tokenDecimal);
    if (qty <= 0) continue;

    const cur = balances.get(contract) || {
      tokenKey: contract,
      symbol: (t.tokenSymbol || 'TOKEN').slice(0, 12),
      name: t.tokenName || t.tokenSymbol || 'Token',
      contractAddress: contract,
      decimals: Number(t.tokenDecimal || 18),
      qty: 0
    };
    if (to === wallet) cur.qty += qty;
    if (from === wallet) cur.qty -= qty;
    balances.set(contract, cur);

    if (from === wallet) {
      if (STABLES.has(contract)) {
        erc20OutUsdByTx.set(t.hash, (erc20OutUsdByTx.get(t.hash) || 0) + qty);
      } else if (contract === WETH) {
        erc20OutWethByTx.set(t.hash, (erc20OutWethByTx.get(t.hash) || 0) + qty);
      }
    }
  }

  // Create lots for incoming ERC-20 transfers
  for (const t of tokentx) {
    const to = (t.to || '').toLowerCase();
    const contract = (t.contractAddress || '').toLowerCase();
    if (to !== wallet || !contract) continue;
    const qty = toUnits(t.value, t.tokenDecimal);
    if (qty <= 0) continue;

    const ts = Number(t.timeStamp || 0) * 1000;
    const stableSpent = erc20OutUsdByTx.get(t.hash) || 0;
    const ethSpent = (ethOutByTx.get(t.hash) || 0) + (erc20OutWethByTx.get(t.hash) || 0);

    let buyPriceUSD = null;
    let note = 'On-chain transfer';
    const symUpper = (t.tokenSymbol || '').toUpperCase();
    if (VERIFIED_BUY_PRICES_USD[symUpper] != null && ts >= new Date('2026-12-01T00:00:00').getTime()) {
      buyPriceUSD = VERIFIED_BUY_PRICES_USD[symUpper];
      note = `Binance Spot Buy ($${buyPriceUSD})`;
    } else if (stableSpent > 0) {
      buyPriceUSD = stableSpent / qty;
      note = `Swap (~$${stableSpent.toFixed(2)} stablecoin)`;
    } else if (ethSpent > 0 && ethUsd > 0) {
      // Note: uses current ETH price as initial estimate until historical lookup refines it
      buyPriceUSD = (ethSpent * ethUsd) / qty;
      note = `Swap (${ethSpent.toFixed(4)} ETH)`;
    }

    lots.push({
      id: `onchain_${contract}_${t.hash}_${t.logIndex || 0}`,
      source: 'onchain',
      wallet: walletAddress,
      tokenKey: contract,
      symbol: (t.tokenSymbol || 'TOKEN').slice(0, 12),
      name: t.tokenName || t.tokenSymbol || 'Token',
      contractAddress: contract,
      txHash: t.hash,
      timestamp: ts,
      qty,
      buyPriceUSD,
      buyPriceINR: buyPriceUSD != null ? buyPriceUSD * fxRate : null,
      needsPrice: buyPriceUSD == null,
      edited: false,
      hidden: false,
      note
    });
  }

  // Filter out tokens whose net on-chain balance is ~0 (already sold/transferred out)
  for (const [key, bal] of balances.entries()) {
    if (bal.qty <= 1e-9) {
      balances.delete(key);
    }
  }

  return { lots, balances };
}

/**
 * Merge newly fetched on-chain lots with existing IndexedDB lots
 * without overwriting user edits or manual lots.
 */
export function reconcileLots(existingLots, onChainLots, fxRate = 85) {
  // Drop temporary seed lots once real on-chain lots are available
  const cleanExisting = existingLots.filter((l) => !String(l.id).startsWith('seed_'));
  const byId = new Map(cleanExisting.map((l) => [l.id, l]));
  const merged = [];

  // Keep all manual lots
  for (const l of cleanExisting) {
    if (l.source === 'manual') merged.push(l);
  }

  for (const fresh of onChainLots) {
    const prev = byId.get(fresh.id);
    if (!prev) {
      merged.push({ ...fresh, original: { ...fresh } });
    } else if (prev.edited) {
      merged.push({ ...prev, original: { ...fresh } });
    } else {
      const verifiedUsd = fresh.buyPriceUSD;
      const finalUsd = verifiedUsd ?? prev.buyPriceUSD;
      merged.push({
        ...fresh,
        hidden: Boolean(prev.hidden),
        buyPriceUSD: finalUsd,
        buyPriceINR: finalUsd != null ? finalUsd * fxRate : null,
        needsPrice: finalUsd == null,
        note: verifiedUsd != null ? fresh.note : prev.note,
        original: { ...fresh }
      });
    }
  }

  merged.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
  return merged;
}

/**
 * Compute drawdowns from a price history array [{ time, usd }] since firstBuyMs.
 */
export function computeDrawdowns(historyPts, firstBuyMs, currentUsd, avgBuyUsd) {
  const fromBuyPct = avgBuyUsd > 0 && currentUsd != null
    ? ((currentUsd - avgBuyUsd) / avgBuyUsd) * 100
    : null;

  if (!historyPts || !historyPts.length || !firstBuyMs) {
    return {
      fromBuyPct,
      fromPeakPct: null,
      maxDrawdownPct: null,
      peakUsd: currentUsd || 0,
      highUsd: currentUsd || 0,
      lowUsd: currentUsd || 0
    };
  }

  const firstSec = Math.floor(firstBuyMs / 1000);
  const sinceBuy = historyPts.filter((p) => p.time >= firstSec);
  const pts = sinceBuy.length ? sinceBuy : historyPts;

  let peak = pts[0].usd;
  let high = pts[0].usd;
  let low = pts[0].usd;
  let maxDd = 0;

  for (const p of pts) {
    if (p.usd > peak) peak = p.usd;
    if (p.usd > high) high = p.usd;
    if (p.usd < low) low = p.usd;
    const dd = peak > 0 ? ((p.usd - peak) / peak) * 100 : 0;
    if (dd < maxDd) maxDd = dd;
  }

  if (currentUsd != null) {
    if (currentUsd > peak) peak = currentUsd;
    if (currentUsd > high) high = currentUsd;
    if (currentUsd < low) low = currentUsd;
  }

  const fromPeakPct = peak > 0 && currentUsd != null ? ((currentUsd - peak) / peak) * 100 : null;
  if (fromPeakPct != null && fromPeakPct < maxDd) maxDd = fromPeakPct;

  return {
    fromBuyPct,
    fromPeakPct,
    maxDrawdownPct: maxDd,
    peakUsd: peak,
    highUsd: high,
    lowUsd: low
  };
}

/**
 * Aggregate active lots into token positions + portfolio totals.
 */
export function buildPortfolio({
  lots,
  balances = {},
  prices,
  histories,
  settings,
  fxRate
}) {
  const hiddenSet = new Set((settings.hiddenTokens || []).map((t) => t.toLowerCase()));
  const trackFromMs = settings.trackFromDate
    ? new Date(`${settings.trackFromDate}T00:00:00`).getTime()
    : 0;

  const activeLots = lots.filter((l) => {
    if (l.hidden) return false;
    if (l.source === 'manual' || l.edited) return true;
    // Only include on-chain purchases from the configured start date (default Dec 1, 2026)
    if (trackFromMs && l.timestamp && l.timestamp < trackFromMs) return false;
    return true;
  });
  const byToken = new Map();

  for (const lot of activeLots) {
    const key = lot.tokenKey.toLowerCase();
    // Skip on-chain-only tokens that have 0 net balance left in the wallet
    const hasManual = lot.source === 'manual' || lot.edited;
    if (!hasManual && Object.keys(balances).length > 0 && !(key in balances)) {
      continue;
    }
    if (!byToken.has(key)) {
      byToken.set(key, {
        tokenKey: key,
        symbol: lot.symbol,
        name: lot.name || lot.symbol,
        contractAddress: lot.contractAddress || '',
        lots: []
      });
    }
    byToken.get(key).lots.push(lot);
  }

  const positions = [];
  const filteredSpam = [];

  for (const [key, group] of byToken.entries()) {
    const priceInfo = prices[key];
    const hasManualLot = group.lots.some((l) => l.source === 'manual' || l.edited);
    const isHidden = hiddenSet.has(key);

    // Auto-filter spam/airdrop tokens (no CoinGecko/DexScreener price and not manually added)
    if (!priceInfo && !hasManualLot) {
      filteredSpam.push({ tokenKey: key, symbol: group.symbol, reason: 'No market price' });
      continue;
    }

    let totalQty = 0;
    let totalInvestedINR = 0;
    let totalInvestedUSD = 0;
    let pricedQty = 0;
    let firstBuyMs = Infinity;
    let needsPriceCount = 0;

    for (const lot of group.lots) {
      const q = Number(lot.qty || 0);
      totalQty += q;
      if (lot.timestamp && lot.timestamp < firstBuyMs) firstBuyMs = lot.timestamp;
      if (lot.buyPriceUSD != null && Number.isFinite(lot.buyPriceUSD)) {
        totalInvestedUSD += q * lot.buyPriceUSD;
        totalInvestedINR += q * lot.buyPriceUSD * fxRate;
        pricedQty += q;
      } else {
        needsPriceCount += 1;
      }
    }

    const currentPriceUSD = priceInfo?.usd ?? 0;
    const currentPriceINR = currentPriceUSD * fxRate;
    const currentValueINR = totalQty * currentPriceINR;
    const currentValueUSD = totalQty * currentPriceUSD;
    const change24hPct = priceInfo?.change24h ?? 0;
    const dayChangeINR = currentValueINR * (change24hPct / 100);

    const avgBuyUSD = pricedQty > 0 ? totalInvestedUSD / pricedQty : 0;
    const avgBuyINR = pricedQty > 0 ? totalInvestedINR / pricedQty : 0;

    const pricedValueINR = pricedQty * currentPriceINR;
    const pnlINR = pricedQty > 0 ? pricedValueINR - totalInvestedINR : 0;
    const pnlPct = totalInvestedINR > 0 ? (pnlINR / totalInvestedINR) * 100 : null;

    const targetMult = settings.targetMultiple || 20;
    const targetPriceINR = avgBuyINR * targetMult;
    const currentMult = avgBuyINR > 0 ? currentPriceINR / avgBuyINR : 0;
    const pctToTarget =
      targetPriceINR > 0 && currentPriceINR > 0
        ? Math.max(0, ((targetPriceINR - currentPriceINR) / currentPriceINR) * 100)
        : null;

    const hist = histories[key] || [];
    const drawdowns = computeDrawdowns(
      hist,
      firstBuyMs === Infinity ? null : firstBuyMs,
      currentPriceUSD,
      avgBuyUSD
    );

    const pos = {
      tokenKey: key,
      symbol: group.symbol,
      name: group.name,
      contractAddress: group.contractAddress,
      logo: priceInfo?.logo || '',
      dexOnly: Boolean(priceInfo?.dexOnly),
      qty: totalQty,
      avgBuyUSD,
      avgBuyINR,
      totalInvestedINR,
      totalInvestedUSD,
      currentPriceUSD,
      currentPriceINR,
      currentValueINR,
      currentValueUSD,
      pnlINR,
      pnlPct,
      change24hPct,
      dayChangeINR,
      targetPriceINR,
      currentMult,
      pctToTarget,
      firstBuyMs: firstBuyMs === Infinity ? Date.now() : firstBuyMs,
      needsPriceCount,
      drawdowns,
      history: hist,
      lots: group.lots,
      hidden: isHidden
    };

    if (!isHidden) {
      positions.push(pos);
    } else {
      filteredSpam.push({ tokenKey: key, symbol: group.symbol, reason: 'Hidden by user' });
    }
  }

  positions.sort((a, b) => b.currentValueINR - a.currentValueINR);

  const totalValueINR = positions.reduce((s, p) => s + p.currentValueINR, 0);
  const totalInvestedINR = positions.reduce((s, p) => s + p.totalInvestedINR, 0);
  const totalPnlINR = positions.reduce((s, p) => s + p.pnlINR, 0);
  const totalPnlPct = totalInvestedINR > 0 ? (totalPnlINR / totalInvestedINR) * 100 : 0;
  const dayChangeINR = positions.reduce((s, p) => s + p.dayChangeINR, 0);
  const dayChangePct = totalValueINR > 0 ? (dayChangeINR / totalValueINR) * 100 : 0;

  const goalINR = settings.goalINR || 30000000;
  const goalPct = Math.min(100, Math.max(0, (totalValueINR / goalINR) * 100));
  const goalRemainingINR = Math.max(0, goalINR - totalValueINR);
  const multipleNeeded = totalValueINR > 0 ? goalINR / totalValueINR : 0;

  return {
    positions,
    filteredSpam,
    totals: {
      totalValueINR,
      totalInvestedINR,
      totalPnlINR,
      totalPnlPct,
      dayChangeINR,
      dayChangePct,
      goalINR,
      goalPct,
      goalRemainingINR,
      multipleNeeded
    }
  };
}

/**
 * Build portfolio time-series for a given range ('1D', '1W', '1M', '3M', '6M', '1Y', 'SINCE_BUY', 'ALL')
 * using cached token histories. Fast (<20ms) for instant <300ms range switching.
 */
export function buildPortfolioSeries(portfolio, rangeId, fxRate) {
  const { positions } = portfolio;
  if (!positions.length) return { points: [], stats: null };

  const nowSec = Math.floor(Date.now() / 1000);
  const rangeObj = RANGES.find((r) => r.id === rangeId) || RANGES[2];

  let startSec;
  if (rangeId === 'SINCE_BUY') {
    const earliest = Math.min(...positions.map((p) => p.firstBuyMs || Date.now()));
    startSec = Math.floor(earliest / 1000);
  } else if (rangeId === 'ALL') {
    startSec = nowSec - 5 * 365 * 86400;
  } else {
    startSec = nowSec - rangeObj.seconds;
  }

  // Collect union of timestamps from positions' histories (bucketed cleanly)
  const sampleCount = rangeId === '1D' ? 24 : 60;
  const step = Math.max(3600, Math.floor((nowSec - startSec) / sampleCount));
  const points = [];

  for (let t = startSec; t <= nowSec; t += step) {
    let valINR = 0;
    for (const pos of positions) {
      if (!pos.history || !pos.history.length) {
        valINR += pos.currentValueINR;
        continue;
      }
      // Find nearest price point <= t
      let priceUsd = pos.history[0].usd;
      for (const pt of pos.history) {
        if (pt.time <= t) priceUsd = pt.usd;
        else break;
      }
      valINR += pos.qty * priceUsd * fxRate;
    }
    points.push({ time: t, value: valINR });
  }

  // Ensure final point matches live value
  points.push({ time: nowSec, value: portfolio.totals.totalValueINR });

  // Deduplicate ascending timestamps
  const deduped = [];
  let lastT = -1;
  for (const pt of points) {
    if (pt.time > lastT) {
      deduped.push(pt);
      lastT = pt.time;
    } else if (deduped.length) {
      deduped[deduped.length - 1] = pt;
    }
  }

  const firstVal = deduped[0]?.value ?? 0;
  const lastVal = deduped[deduped.length - 1]?.value ?? 0;
  const changeINR = lastVal - firstVal;
  const changePct = firstVal > 0 ? (changeINR / firstVal) * 100 : 0;

  let high = -Infinity;
  let low = Infinity;
  let peak = 0;
  let maxDd = 0;
  for (const pt of deduped) {
    if (pt.value > high) high = pt.value;
    if (pt.value < low) low = pt.value;
    if (pt.value > peak) peak = pt.value;
    const dd = peak > 0 ? ((pt.value - peak) / peak) * 100 : 0;
    if (dd < maxDd) maxDd = dd;
  }

  const invested = portfolio.totals.totalInvestedINR;
  const drawdownFromBuy = invested > 0 ? ((lastVal - invested) / invested) * 100 : null;
  const drawdownFromPeak = peak > 0 ? ((lastVal - peak) / peak) * 100 : null;

  return {
    points: deduped,
    stats: {
      changeINR,
      changePct,
      highINR: high === -Infinity ? 0 : high,
      lowINR: low === Infinity ? 0 : low,
      drawdownFromBuy,
      drawdownFromPeak,
      maxDrawdown: maxDd
    }
  };
}
