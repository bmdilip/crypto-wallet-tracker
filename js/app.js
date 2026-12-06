/**
 * Main application controller:
 * - State management, IndexedDB hydration, live auto-refresh (60s), pull-to-refresh
 * - Event delegation for tabs, currency toggle, range chips, swipe-to-hide, and CRUD sheets
 */

import {
  getSettings,
  saveSettings,
  getAllLots,
  putLot,
  putLotsBulk,
  deleteLot,
  clearAllCache,
  exportBackup,
  importBackup,
  DEFAULT_BINANCE_TEMP
} from './db.js';
import {
  fetchUsdToInr,
  fetchWalletTransfers,
  fetchLivePrices,
  fetchTokenHistory,
  fetchBinanceTempPrices
} from './api.js';
import {
  parseOnChainLots,
  reconcileLots,
  buildPortfolio,
  VERIFIED_BUY_PRICES_USD,
  BASELINE_WALLET_LOTS
} from './portfolio.js';
import {
  renderHome,
  renderHoldings,
  renderActivity,
  renderGoals,
  renderSettings,
  renderTokenDetailSheet,
  renderLotFormSheet,
  renderBinanceTempSheet
} from './ui.js';
import { formatTimeHMS, formatMoney } from './format.js';

const TAB_TITLES = {
  home: 'Overview',
  holdings: 'Holdings',
  activity: 'Activity',
  goals: 'Goals',
  settings: 'Settings'
};

const state = {
  tab: 'home',
  settings: null,
  lots: [],
  balances: {},
  prices: {},
  tempPrices: {},
  histories: {},
  fxRate: 85,
  portfolio: { positions: [], filteredSpam: [], totals: { totalValueINR: 0, totalInvestedINR: 0, totalPnlINR: 0, totalPnlPct: 0, dayChangeINR: 0, dayChangePct: 0, goalINR: 30000000, goalPct: 0, goalRemainingINR: 30000000, multipleNeeded: 0 } },
  homeRange: '1D',
  holdingsSearch: '',
  holdingsSort: 'value',
  expandedHoldingKey: null,
  whatIfMult: 5,
  isLoading: true,
  lastUpdated: null,
  activeDetailTokenKey: null,
  detailRange: '1D'
};

let refreshTimer = null;
let toastTimer = null;

function qs(sel) { return document.querySelector(sel); }

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme === 'light' ? 'light' : 'dark');
}

function updateTopBar() {
  qs('#page-title').textContent = TAB_TITLES[state.tab] || 'VaultPulse';
  qs('#currency-label').textContent = state.settings.currency === 'USD' ? '$ USD' : '₹ INR';
  qs('#last-updated').textContent = `Last updated ${formatTimeHMS(state.lastUpdated)}`;
}

function setBanner(type, message) {
  const el = qs('#status-banner');
  if (!message) {
    el.className = 'status-banner hidden';
    el.textContent = '';
    return;
  }
  el.className = `status-banner ${type}`;
  el.textContent = message;
}

function showToast(message, actionLabel = '', onAction = null) {
  const toast = qs('#toast');
  const msgEl = qs('#toast-message');
  const btn = qs('#toast-action');
  msgEl.textContent = message;
  if (actionLabel && onAction) {
    btn.textContent = actionLabel;
    btn.classList.remove('hidden');
    btn.onclick = () => {
      toast.classList.add('hidden');
      onAction();
    };
  } else {
    btn.classList.add('hidden');
    btn.onclick = null;
  }
  toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add('hidden'), 5000);
}

function openSheet(title) {
  qs('#sheet-title').textContent = title;
  qs('#sheet-backdrop').classList.remove('hidden');
  qs('#sheet-backdrop').setAttribute('aria-hidden', 'false');
}

function closeSheet() {
  qs('#sheet-backdrop').classList.add('hidden');
  qs('#sheet-backdrop').setAttribute('aria-hidden', 'true');
  state.activeDetailTokenKey = null;
}

function rebuildPortfolio() {
  state.portfolio = buildPortfolio({
    lots: state.lots,
    balances: state.balances,
    prices: state.prices,
    histories: state.histories,
    settings: state.settings,
    fxRate: state.fxRate
  });
}

function renderActiveView() {
  updateTopBar();
  const views = ['home', 'holdings', 'activity', 'goals', 'settings'];
  for (const v of views) {
    const el = qs(`#view-${v}`);
    el.classList.toggle('active', v === state.tab);
  }
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === state.tab);
  });

  if (state.tab === 'home') renderHome(qs('#view-home'), state);
  else if (state.tab === 'holdings') renderHoldings(qs('#view-holdings'), state);
  else if (state.tab === 'activity') renderActivity(qs('#view-activity'), state);
  else if (state.tab === 'goals') renderGoals(qs('#view-goals'), state);
  else if (state.tab === 'settings') renderSettings(qs('#view-settings'), state);
}

async function syncAllData({ force = false } = {}) {
  const refreshBtn = qs('#refresh-btn');
  refreshBtn.classList.add('spinning');

  if (!navigator.onLine) {
    setBanner('offline', `Offline – last updated ${formatTimeHMS(state.lastUpdated)}`);
    refreshBtn.classList.remove('spinning');
    return;
  }

  try {
    setBanner('', '');
    state.fxRate = await fetchUsdToInr();

    // 1. Fetch on-chain transfers for your dedicated wallet
    const allOnChainLots = [];
    const mergedBalances = {};
    for (const wallet of state.settings.wallets) {
      if (!wallet) continue;
      try {
        const txs = await fetchWalletTransfers(wallet, state.settings, { force });
        const ethUsd = state.prices.eth?.usd || 0;
        const parsed = parseOnChainLots(wallet, txs, { ethUsd, fxRate: state.fxRate });
        allOnChainLots.push(...parsed.lots);
        for (const [k, v] of parsed.balances.entries()) {
          mergedBalances[k] = v;
        }
      } catch (err) {
        console.warn('Wallet fetch failed:', wallet, err);
      }
    }
    if (Object.keys(mergedBalances).length) {
      state.balances = mergedBalances;
    }

    if (allOnChainLots.length) {
      state.lots = reconcileLots(state.lots, allOnChainLots, state.fxRate);
      await putLotsBulk(state.lots);
    }

    // 2. Fetch live prices only for active (Dec+ & non-zero balance) tokens
    const trackFromMs = state.settings.trackFromDate
      ? new Date(`${state.settings.trackFromDate}T00:00:00`).getTime()
      : 0;
    const contracts = [...new Set(
      state.lots
        .filter((l) =>
          !l.hidden &&
          l.tokenKey !== 'eth' &&
          (l.source === 'manual' || l.edited || ((!trackFromMs || l.timestamp >= trackFromMs) && (Object.keys(state.balances).length === 0 || l.tokenKey in state.balances)))
        )
        .map((l) => l.tokenKey)
    )];
    state.prices = await fetchLivePrices({
      contracts,
      includeEth: true,
      proxyUrl: state.settings.proxyUrl
    });
    state.tempPrices = await fetchBinanceTempPrices(state.settings.binanceTemp);

    state.lastUpdated = Date.now();
    rebuildPortfolio();
    renderActiveView();

    // 3. Fetch hourly (1D/1W) + daily (1M+) chart histories for visible positions & BTC
    const visiblePositions = state.portfolio.positions.slice(0, 15);
    const historyTargets = [
      ...visiblePositions.map((p) => ({ tokenKey: p.tokenKey, symbol: p.symbol })),
      { tokenKey: 'btc', symbol: 'BTC' }
    ];
    await Promise.allSettled(
      historyTargets.map(async ({ tokenKey, symbol }) => {
        const [hourly, daily] = await Promise.all([
          fetchTokenHistory(tokenKey, '7', state.settings.proxyUrl, symbol, '1h'),
          fetchTokenHistory(tokenKey, '365', state.settings.proxyUrl, symbol, '1d')
        ]);
        // Merge daily older points + hourly recent 7d points for smooth 1D/1W/1M/1Y charts
        const hourlyStart = hourly.length ? hourly[0].time : Infinity;
        const combined = [
          ...daily.filter((p) => p.time < hourlyStart),
          ...hourly
        ];
        if (combined.length) {
          state.histories[tokenKey] = combined;
        }
      })
    );

    rebuildPortfolio();
    renderActiveView();
  } catch (err) {
    setBanner('error', `Sync warning: ${err.message || 'Unable to reach APIs'}`);
  } finally {
    state.isLoading = false;
    refreshBtn.classList.remove('spinning');
  }
}

function scheduleAutoRefresh() {
  clearInterval(refreshTimer);
  const sec = Math.max(15, Number(state.settings?.refreshSec || 60));
  refreshTimer = setInterval(() => {
    if (document.visibilityState === 'visible') {
      syncAllData({ force: false });
    }
  }, sec * 1000);
}

function openTokenDetail(tokenKey) {
  const pos = state.portfolio.positions.find((p) => p.tokenKey === tokenKey);
  if (!pos) return;
  state.activeDetailTokenKey = tokenKey;
  state.detailRange = '1D';
  openSheet(`${pos.name} (${pos.symbol})`);
  renderTokenDetailSheet(qs('#sheet-body'), pos, state, state.detailRange);
}

function openLotModal(lotId = null) {
  const lot = lotId ? state.lots.find((l) => l.id === lotId) : null;
  openSheet(lot ? `Edit ${lot.symbol} Lot` : 'Add Manual Lot');
  renderLotFormSheet(qs('#sheet-body'), lot, state.settings.currency, state.fxRate);

  const form = qs('#lot-form');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const symbol = qs('#lf-symbol').value.trim().toUpperCase();
    const contractAddress = qs('#lf-contract').value.trim().toLowerCase();
    const qty = Number(qs('#lf-qty').value);
    const rawPrice = qs('#lf-price').value.trim();
    const dateVal = qs('#lf-date').value;
    const note = qs('#lf-note').value.trim();
    const errEl = qs('#lf-error');

    if (!symbol || !Number.isFinite(qty) || qty <= 0 || !dateVal) {
      errEl.textContent = 'Please enter a valid symbol, positive quantity, and date.';
      errEl.classList.remove('hidden');
      return;
    }

    let buyPriceUSD = null;
    let buyPriceINR = null;
    if (rawPrice !== '') {
      const p = Number(rawPrice);
      if (!Number.isFinite(p) || p < 0) {
        errEl.textContent = 'Buy price must be a non-negative number.';
        errEl.classList.remove('hidden');
        return;
      }
      if (state.settings.currency === 'USD') {
        buyPriceUSD = p;
        buyPriceINR = p * state.fxRate;
      } else {
        buyPriceINR = p;
        buyPriceUSD = p / state.fxRate;
      }
    }

    const tokenKey = contractAddress || 'eth';
    const updated = {
      ...(lot || {}),
      id: lot ? lot.id : `manual_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      source: lot ? lot.source : 'manual',
      wallet: lot?.wallet || state.settings.wallets[0],
      tokenKey,
      symbol,
      name: lot?.name || symbol,
      contractAddress,
      timestamp: new Date(dateVal).getTime(),
      qty,
      buyPriceUSD,
      buyPriceINR,
      needsPrice: buyPriceUSD == null,
      edited: lot ? true : false,
      hidden: false,
      note
    };

    await putLot(updated);
    state.lots = await getAllLots();
    rebuildPortfolio();
    closeSheet();
    renderActiveView();
    showToast(lot ? 'Lot updated' : 'Manual lot added');
    if (!state.prices[tokenKey]) syncAllData({ force: false });
  };
}

function bindEvents() {
  // Bottom nav
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.tab = btn.dataset.tab;
      renderActiveView();
    });
  });

  // Currency toggle
  qs('#currency-toggle').addEventListener('click', async () => {
    state.settings.currency = state.settings.currency === 'INR' ? 'USD' : 'INR';
    await saveSettings(state.settings);
    renderActiveView();
  });

  // Manual refresh
  qs('#refresh-btn').addEventListener('click', () => syncAllData({ force: true }));

  // Sheet close
  qs('#sheet-close').addEventListener('click', closeSheet);
  qs('#sheet-backdrop').addEventListener('click', (e) => {
    if (e.target === qs('#sheet-backdrop')) closeSheet();
  });

  // Tooltip close
  qs('#tooltip-close').addEventListener('click', () => qs('#tooltip-popover').classList.add('hidden'));
  qs('#tooltip-popover').addEventListener('click', (e) => {
    if (e.target === qs('#tooltip-popover')) qs('#tooltip-popover').classList.add('hidden');
  });

  // Global delegated clicks
  document.addEventListener('click', async (e) => {
    const tipBtn = e.target.closest('[data-tooltip]');
    if (tipBtn) {
      e.stopPropagation();
      qs('#tooltip-text').textContent = tipBtn.dataset.tooltip;
      qs('#tooltip-popover').classList.remove('hidden');
      return;
    }

    const rangeBtn = e.target.closest('#home-range-bar [data-range]');
    if (rangeBtn) {
      state.homeRange = rangeBtn.dataset.range;
      renderHome(qs('#view-home'), state);
      return;
    }

    const detailRangeBtn = e.target.closest('#detail-range-bar [data-detail-range]');
    if (detailRangeBtn && state.activeDetailTokenKey) {
      state.detailRange = detailRangeBtn.dataset.detailRange;
      const pos = state.portfolio.positions.find((p) => p.tokenKey === state.activeDetailTokenKey);
      if (pos) renderTokenDetailSheet(qs('#sheet-body'), pos, state, state.detailRange);
      return;
    }

    const toggleRow = e.target.closest('[data-toggle-holding]');
    if (toggleRow) {
      const key = toggleRow.dataset.toggleHolding;
      if (key === 'btc') return;
      state.expandedHoldingKey = state.expandedHoldingKey === key ? null : key;
      renderHoldings(qs('#view-holdings'), state);
      return;
    }

    if (e.target.closest('#open-binance-temp-btn')) {
      openSheet('Binance Temp Holdings');
      renderBinanceTempSheet(qs('#sheet-body'), state);
      return;
    }

    const editTempBtn = e.target.closest('[data-edit-temp]');
    if (editTempBtn) {
      const id = editTempBtn.dataset.editTemp;
      const item = (state.settings.binanceTemp || []).find((x) => x.id === id);
      if (!item) return;
      const newQtyStr = window.prompt(`Update ${item.symbol} ${item.kind === 'futures' ? 'Margin (USD)' : 'Quantity'}:`, item.kind === 'futures' ? item.marginUsd : item.qty);
      if (newQtyStr === null) return;
      const val = Number(newQtyStr);
      if (!Number.isFinite(val) || val < 0) return;
      if (val === 0) {
        state.settings.binanceTemp = state.settings.binanceTemp.filter((x) => x.id !== id);
      } else if (item.kind === 'futures') {
        item.marginUsd = val;
      } else {
        item.qty = val;
      }
      await saveSettings(state.settings);
      renderBinanceTempSheet(qs('#sheet-body'), state);
      renderActiveView();
      return;
    }

    const tokenTrigger = e.target.closest('[data-open-token]');
    if (tokenTrigger) {
      openTokenDetail(tokenTrigger.dataset.openToken);
      return;
    }

    if (e.target.closest('#add-lot-btn')) {
      openLotModal(null);
      return;
    }

    const editBtn = e.target.closest('[data-edit-lot]');
    if (editBtn) {
      openLotModal(editBtn.dataset.editLot);
      return;
    }

    const revertBtn = e.target.closest('[data-revert-lot]');
    if (revertBtn) {
      const lot = state.lots.find((l) => l.id === revertBtn.dataset.revertLot);
      if (lot && lot.original) {
        const restored = { ...lot.original, original: lot.original, edited: false, hidden: false };
        await putLot(restored);
        state.lots = await getAllLots();
        rebuildPortfolio();
        renderActiveView();
        showToast('Reverted to on-chain data');
      }
      return;
    }

    const delBtn = e.target.closest('[data-delete-lot]');
    if (delBtn) {
      const lot = state.lots.find((l) => l.id === delBtn.dataset.deleteLot);
      if (!lot) return;
      if (lot.source === 'manual') {
        await deleteLot(lot.id);
        state.lots = await getAllLots();
        rebuildPortfolio();
        renderActiveView();
        showToast('Lot deleted', 'Undo', async () => {
          await putLot(lot);
          state.lots = await getAllLots();
          rebuildPortfolio();
          renderActiveView();
        });
      } else {
        const prevHidden = lot.hidden;
        await putLot({ ...lot, hidden: true });
        state.lots = await getAllLots();
        rebuildPortfolio();
        renderActiveView();
        showToast('Lot hidden', 'Undo', async () => {
          await putLot({ ...lot, hidden: prevHidden });
          state.lots = await getAllLots();
          rebuildPortfolio();
          renderActiveView();
        });
      }
      return;
    }

    const unhideBtn = e.target.closest('[data-unhide-token]');
    if (unhideBtn) {
      const addr = unhideBtn.dataset.unhideToken;
      state.settings.hiddenTokens = (state.settings.hiddenTokens || []).filter((t) => t !== addr);
      await saveSettings(state.settings);
      rebuildPortfolio();
      renderActiveView();
      return;
    }

    if (e.target.closest('#save-settings-btn')) {
      state.settings.trackFromDate = qs('#set-track-from')?.value || '2026-12-01';
      state.settings.btcBenchmarkUSD = Math.max(1, Number(qs('#set-btc-entry')?.value) || 53000);
      state.settings.proxyUrl = qs('#set-proxy').value.trim();
      state.settings.etherscanKey = qs('#set-etherscan').value.trim();
      state.settings.goalINR = Math.max(1000, Number(qs('#set-goal').value) || 30000000);
      state.settings.targetMultiple = Math.max(1, Number(qs('#set-mult').value) || 20);
      state.settings.refreshSec = Math.max(15, Number(qs('#set-refresh').value) || 60);
      state.settings.theme = qs('#set-theme').value;
      await saveSettings(state.settings);
      applyTheme(state.settings.theme);
      scheduleAutoRefresh();
      showToast('Settings saved');
      syncAllData({ force: true });
      return;
    }

    if (e.target.closest('#export-json-btn')) {
      const data = await exportBackup();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `vaultpulse-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      return;
    }

    if (e.target.closest('#clear-cache-btn')) {
      await clearAllCache();
      showToast('Cache cleared — syncing fresh data');
      syncAllData({ force: true });
    }
  });

  // Search, sort, what-if slider, and JSON import
  document.addEventListener('input', (e) => {
    if (e.target.id === 'holdings-search') {
      state.holdingsSearch = e.target.value;
      renderHoldings(qs('#view-holdings'), state);
      const input = qs('#holdings-search');
      if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
    } else if (e.target.id === 'whatif-slider') {
      state.whatIfMult = Number(e.target.value);
      qs('#whatif-mult-label').textContent = `${state.whatIfMult}x`;
      qs('#whatif-result').textContent = formatMoney(
        state.portfolio.totals.totalValueINR * state.whatIfMult,
        state.settings.currency,
        state.fxRate,
        { compact: true }
      );
    }
  });

  document.addEventListener('change', async (e) => {
    if (e.target.id === 'holdings-sort') {
      state.holdingsSort = e.target.value;
      renderHoldings(qs('#view-holdings'), state);
    } else if (e.target.id === 'import-json-input' && e.target.files?.[0]) {
      try {
        const text = await e.target.files[0].text();
        await importBackup(JSON.parse(text));
        state.settings = await getSettings();
        state.lots = await getAllLots();
        applyTheme(state.settings.theme);
        rebuildPortfolio();
        renderActiveView();
        showToast('Backup restored');
      } catch (err) {
        showToast(`Import failed: ${err.message}`);
      }
    }
  });

  // Swipe-left to hide token in Holdings
  let swipeStartX = 0;
  let swipeCard = null;
  document.addEventListener('touchstart', (e) => {
    const card = e.target.closest('.holding-card');
    if (!card) return;
    swipeStartX = e.touches[0].clientX;
    swipeCard = card;
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    if (!swipeCard) return;
    const dx = e.touches[0].clientX - swipeStartX;
    if (dx < -10) {
      swipeCard.style.transform = `translateX(${Math.max(-90, dx)}px)`;
    }
  }, { passive: true });

  document.addEventListener('touchend', async (e) => {
    if (!swipeCard) return;
    const dx = e.changedTouches[0].clientX - swipeStartX;
    const tokenKey = swipeCard.dataset.openToken;
    swipeCard.style.transform = '';
    swipeCard = null;

    if (dx < -70 && tokenKey) {
      state.settings.hiddenTokens = [...new Set([...(state.settings.hiddenTokens || []), tokenKey])];
      await saveSettings(state.settings);
      rebuildPortfolio();
      renderActiveView();
      showToast('Token hidden', 'Undo', async () => {
        state.settings.hiddenTokens = (state.settings.hiddenTokens || []).filter((t) => t !== tokenKey);
        await saveSettings(state.settings);
        rebuildPortfolio();
        renderActiveView();
      });
    }
  });

  // Pull-to-refresh on mobile
  let ptrStartY = 0;
  const mainEl = qs('#main-content');
  mainEl.addEventListener('touchstart', (e) => {
    if (window.scrollY === 0) ptrStartY = e.touches[0].clientY;
    else ptrStartY = 0;
  }, { passive: true });

  mainEl.addEventListener('touchmove', (e) => {
    if (!ptrStartY) return;
    if (e.touches[0].clientY - ptrStartY > 65) {
      qs('#ptr-indicator').classList.add('visible');
    }
  }, { passive: true });

  mainEl.addEventListener('touchend', async () => {
    const ind = qs('#ptr-indicator');
    if (ind.classList.contains('visible')) {
      await syncAllData({ force: true });
      ind.classList.remove('visible');
    }
    ptrStartY = 0;
  });

  window.addEventListener('online', () => syncAllData({ force: false }));
  window.addEventListener('offline', () => setBanner('offline', `Offline – last updated ${formatTimeHMS(state.lastUpdated)}`));
}

async function init() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
  state.settings = await getSettings();
  if (!localStorage.getItem('vp_hide_eth_v1')) {
    if (!state.settings.hiddenTokens.includes('eth')) {
      state.settings.hiddenTokens = [...state.settings.hiddenTokens, 'eth'];
      await saveSettings(state.settings);
    }
    localStorage.setItem('vp_hide_eth_v1', '1');
  }
  if (!localStorage.getItem('vp_usd_default_v1')) {
    state.settings.currency = 'USD';
    await saveSettings(state.settings);
    localStorage.setItem('vp_usd_default_v1', '1');
  }
  if (!localStorage.getItem('vp_btemp_v2')) {
    state.settings.binanceTemp = DEFAULT_BINANCE_TEMP;
    await saveSettings(state.settings);
    localStorage.setItem('vp_btemp_v2', '1');
  }
  state.lots = await getAllLots();
  // Seed baseline wallet lots on fresh devices (e.g. iPhone Safari) so portfolio renders immediately even if Blockscout rate-limits
  if (!state.lots.length) {
    state.lots = BASELINE_WALLET_LOTS.map((l) => ({ ...l, buyPriceINR: l.buyPriceUSD * state.fxRate }));
    await putLotsBulk(state.lots);
  }
  // Ensure verified Binance Spot buy prices are applied to unedited Dec 2026+ lots
  let patched = false;
  const decStart = new Date('2026-12-01T00:00:00').getTime();
  for (const lot of state.lots) {
    const sym = (lot.symbol || '').toUpperCase();
    const verifiedUsd = VERIFIED_BUY_PRICES_USD[sym];
    if (!lot.edited && verifiedUsd != null && lot.timestamp >= decStart && lot.buyPriceUSD !== verifiedUsd) {
      lot.buyPriceUSD = verifiedUsd;
      lot.buyPriceINR = verifiedUsd * state.fxRate;
      lot.needsPrice = false;
      lot.note = `Binance Spot Buy ($${verifiedUsd})`;
      patched = true;
    }
  }
  if (patched) await putLotsBulk(state.lots);
  applyTheme(state.settings.theme);
  bindEvents();
  rebuildPortfolio();
  renderActiveView();
  await syncAllData({ force: false });
  scheduleAutoRefresh();
}

init();
