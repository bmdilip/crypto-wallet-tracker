/**
 * UI renderers for all 5 tabs, Token Detail sheet, and Lot CRUD sheet.
 */

import {
  formatMoney,
  formatPct,
  formatQty,
  formatDateShort,
  formatDateInput,
  escapeHtml
} from './format.js';
import { RANGES, buildPortfolioSeries, computeDrawdowns } from './portfolio.js';
import { mountAreaChart, renderSparklineSVG } from './charts.js';

const TOOLTIPS = {
  value: 'Current market value of all visible tokens in your wallet(s) converted at the live USD/INR rate.',
  invested: 'Total cost basis across all lots with a known or manually entered buy price.',
  pnl: 'Unrealized profit or loss: Current Value minus Total Invested.',
  day: 'Estimated 24-hour value change based on each token’s 24h price change.',
  goal: 'Progress toward your long-term portfolio target (default ₹3 Crore, editable in Settings).',
  ddBuy: 'Drawdown from buy price: (Current Price − Avg Buy Price) ÷ Avg Buy Price.',
  ddPeak: 'Drawdown from peak since purchase: (Current Price − Highest Price Since First Buy) ÷ Peak Price.',
  maxDd: 'Max drawdown: the deepest peak-to-trough drop observed since your first purchase.'
};

let activeHomeChart = null;
let activeDetailChart = null;

function infoBtn(key) {
  return `<button class="info-btn" type="button" data-tooltip="${escapeHtml(TOOLTIPS[key] || '')}" aria-label="Info">i</button>`;
}

export function renderSkeletonHome() {
  return `
    <div class="card hero-card">
      <div class="skeleton" style="height:14px;width:120px;margin-bottom:10px;"></div>
      <div class="skeleton" style="height:36px;width:210px;margin-bottom:14px;"></div>
      <div class="skeleton" style="height:44px;width:100%;"></div>
    </div>
    <div class="card">
      <div class="skeleton" style="height:220px;width:100%;"></div>
    </div>
  `;
}

export function computeBinanceTempSummary(settings, tempPrices = {}, fxRate = 85) {
  const items = settings?.binanceTemp || [];
  let totalUsd = 0;
  let totalPnlUsd = 0;
  const rows = items.map((item) => {
    const live = tempPrices[item.symbol.toUpperCase()];
    const priceUsd = live?.usd ?? item.lastUsd ?? item.entryUsd ?? 0;
    const change24h = live?.change24h ?? item.change24h ?? 0;
    let valueUsd = 0;
    let pnlUsd = 0;
    let pnlPct = 0;
    if (item.kind === 'futures') {
      pnlUsd = (priceUsd - item.entryUsd) * item.qty;
      valueUsd = (item.marginUsd || 0) + pnlUsd;
      pnlPct = item.marginUsd > 0 ? (pnlUsd / item.marginUsd) * 100 : 0;
    } else {
      valueUsd = item.qty * priceUsd;
      const costUsd = item.qty * (item.entryUsd || priceUsd);
      pnlUsd = valueUsd - costUsd;
      pnlPct = costUsd > 0 ? (pnlUsd / costUsd) * 100 : 0;
    }
    totalUsd += valueUsd;
    totalPnlUsd += pnlUsd;
    return {
      ...item,
      priceUsd,
      change24h,
      valueUsd,
      valueINR: valueUsd * fxRate,
      pnlUsd,
      pnlINR: pnlUsd * fxRate,
      pnlPct
    };
  });
  return {
    rows,
    totalUsd,
    totalINR: totalUsd * fxRate,
    totalPnlUsd,
    totalPnlINR: totalPnlUsd * fxRate
  };
}

export function renderHome(container, state) {
  const { portfolio, settings, fxRate, homeRange, isLoading, prices, histories, tempPrices } = state;
  if (isLoading && !portfolio.positions.length) {
    container.innerHTML = renderSkeletonHome();
    return;
  }

  const cur = settings.currency;
  const { totals, positions } = portfolio;
  const pnlCls = totals.totalPnlINR >= 0 ? 'pos' : 'neg';
  const dayCls = totals.dayChangeINR >= 0 ? 'pos' : 'neg';
  const tempSummary = computeBinanceTempSummary(settings, tempPrices, fxRate);
  const combinedTotalINR = totals.totalValueINR + tempSummary.totalINR;

  const btcEntryUsd = settings.btcBenchmarkUSD || 53000;
  const btcNowUsd = prices?.btc?.usd ?? null;
  const btc24hPct = prices?.btc?.change24h ?? null;
  const btcSinceBuyPct = btcNowUsd && btcEntryUsd > 0 ? ((btcNowUsd - btcEntryUsd) / btcEntryUsd) * 100 : null;
  const vsBtcPct = btcSinceBuyPct != null ? totals.totalPnlPct - btcSinceBuyPct : null;

  let btc7dPct = null;
  const btcHist = histories?.btc || [];
  if (btcNowUsd && btcHist.length) {
    const weekAgoSec = Math.floor(Date.now() / 1000) - 7 * 86400;
    const weekPt = btcHist.find((p) => p.time >= weekAgoSec) || btcHist[0];
    if (weekPt?.usd > 0) btc7dPct = ((btcNowUsd - weekPt.usd) / weekPt.usd) * 100;
  }

  const seriesResult = buildPortfolioSeries(portfolio, homeRange, fxRate);
  const stats = seriesResult.stats || {
    changeINR: 0,
    changePct: 0,
    highINR: 0,
    lowINR: 0,
    drawdownFromBuy: null,
    drawdownFromPeak: null
  };

  const moverItems = positions.map((p) => ({
    tokenKey: p.tokenKey,
    symbol: p.symbol,
    change24hPct: p.change24hPct ?? 0,
    priceINR: p.currentPriceINR,
    subLabel: formatMoney(p.currentValueINR, cur, fxRate, { compact: true })
  }));
  if (btcNowUsd) {
    moverItems.push({
      tokenKey: '',
      symbol: 'BTC',
      change24hPct: btc24hPct ?? 0,
      priceINR: btcNowUsd * fxRate,
      subLabel: `Entry ${formatMoney(btcEntryUsd * fxRate, cur, fxRate, { compact: true })}`
    });
  }
  const topMovers = moverItems.sort((a, b) => (b.change24hPct || 0) - (a.change24hPct || 0));

  container.innerHTML = `
    <div class="card hero-card">
      <div class="card-header">
        <span class="card-label">Portfolio Value ${infoBtn('value')}</span>
        <div style="display:flex;align-items:center;gap:6px;">
          <button id="open-binance-temp-btn" class="badge badge-info" style="border:1px solid var(--border-strong);cursor:pointer;padding:4px 9px;" type="button">Binance Temp ↗</button>
          <span class="badge badge-muted">${positions.length} token${positions.length === 1 ? '' : 's'}</span>
        </div>
      </div>
      <div class="hero-value tabular" style="display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;">
        <span>${formatMoney(totals.totalValueINR, cur, fxRate)}</span>
        <span class="muted tabular" style="font-size:15px;font-weight:600;">(${formatMoney(combinedTotalINR, cur, fxRate, { decimals: 0 })})</span>
      </div>
      <div class="tabular" style="font-size:13px;font-weight:700;color:var(--accent);margin:-2px 0 10px;">
        Binance Temp: ${formatMoney(tempSummary.totalINR, cur, fxRate)}
      </div>
      <div class="hero-submetrics">
        <div>
          <div class="submetric-label">Invested ${infoBtn('invested')}</div>
          <div class="submetric-val tabular">${formatMoney(totals.totalInvestedINR, cur, fxRate, { compact: true })}</div>
        </div>
        <div>
          <div class="submetric-label">Total P&amp;L ${infoBtn('pnl')}</div>
          <div class="submetric-val tabular ${pnlCls}">
            ${formatMoney(totals.totalPnlINR, cur, fxRate, { compact: true })} (${formatPct(totals.totalPnlPct)})
          </div>
        </div>
        <div>
          <div class="submetric-label">24h Change ${infoBtn('day')}</div>
          <div class="submetric-val tabular ${dayCls}">
            ${formatMoney(totals.dayChangeINR, cur, fxRate, { compact: true })} (${formatPct(totals.dayChangePct)})
          </div>
        </div>
      </div>
    </div>

    ${topMovers.length ? `
      <div class="card">
        <div class="card-header">
          <span class="card-label">Top Gainers &amp; Losers (Live 24h)</span>
        </div>
        <div class="movers-grid">
          ${topMovers.slice(0, 6).map((p) => `
            <div class="mover-card" ${p.tokenKey ? `data-open-token="${escapeHtml(p.tokenKey)}"` : ''}>
              <div style="font-weight:700;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(p.symbol)}</div>
              <div class="tabular ${p.change24hPct >= 0 ? 'pos' : 'neg'}" style="font-weight:700;font-size:12px;margin-top:1px;white-space:nowrap;">
                ${formatPct(p.change24hPct)}
              </div>
              <div class="tabular" style="font-weight:600;font-size:11px;margin:3px 0 1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                ${formatMoney(p.priceINR, cur, fxRate)}
              </div>
              <div class="muted tabular" style="font-size:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(p.subLabel)}</div>
            </div>
          `).join('')}
        </div>
      </div>
    ` : ''}

    <div class="card">
      <div class="chip-bar" id="home-range-bar">
        ${RANGES.map((r) => `<button class="chip ${r.id === homeRange ? 'active' : ''}" data-range="${r.id}" type="button">${r.label}</button>`).join('')}
      </div>
      <div id="home-chart" class="chart-box"></div>
      <div class="period-stats-grid">
        <div class="stat-tile">
          <div class="stat-tile-label">Period Change</div>
          <div class="stat-tile-value tabular ${stats.changeINR >= 0 ? 'pos' : 'neg'}">
            ${formatMoney(stats.changeINR, cur, fxRate, { compact: true })} (${formatPct(stats.changePct)})
          </div>
        </div>
        <div class="stat-tile">
          <div class="stat-tile-label">High / Low</div>
          <div class="stat-tile-value tabular">
            ${formatMoney(stats.highINR, cur, fxRate, { compact: true })} / ${formatMoney(stats.lowINR, cur, fxRate, { compact: true })}
          </div>
        </div>
        <div class="stat-tile">
          <div class="stat-tile-label">DD from Buy ${infoBtn('ddBuy')}</div>
          <div class="stat-tile-value tabular ${(stats.drawdownFromBuy ?? 0) >= 0 ? 'pos' : 'neg'}">
            ${formatPct(stats.drawdownFromBuy)}
          </div>
        </div>
        <div class="stat-tile">
          <div class="stat-tile-label">DD from Peak ${infoBtn('ddPeak')}</div>
          <div class="stat-tile-value tabular ${(stats.drawdownFromPeak ?? 0) >= 0 ? 'pos' : 'neg'}">
            ${formatPct(stats.drawdownFromPeak)}
          </div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <span class="card-label">Goal: ${formatMoney(totals.goalINR, cur, fxRate, { compact: true })} ${infoBtn('goal')}</span>
        <span class="tabular" style="font-weight:700;color:var(--accent);">${totals.goalPct.toFixed(1)}%</span>
      </div>
      <div class="progress-track">
        <div class="progress-fill" style="width:${totals.goalPct.toFixed(2)}%"></div>
      </div>
      <div class="progress-meta tabular">
        <span>Remaining: ${formatMoney(totals.goalRemainingINR, cur, fxRate, { compact: true })}</span>
        <span>${totals.multipleNeeded > 0 ? `Needs ${totals.multipleNeeded.toFixed(2)}x more` : 'Add holdings to track'}</span>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <span class="card-label">BTC Benchmark (Entry: ${formatMoney(btcEntryUsd * fxRate, cur, fxRate, { decimals: 0 })})</span>
        ${vsBtcPct != null ? `<span class="badge ${vsBtcPct >= 0 ? 'badge-info' : 'badge-warn'} tabular">${vsBtcPct >= 0 ? '+' : ''}${vsBtcPct.toFixed(2)}% vs BTC</span>` : ''}
      </div>
      <div class="hero-submetrics" style="border-top:none;padding-top:0;grid-template-columns:repeat(4,1fr);">
        <div>
          <div class="submetric-label">BTC Now</div>
          <div class="submetric-val tabular">${btcNowUsd ? formatMoney(btcNowUsd * fxRate, cur, fxRate, { decimals: 0 }) : '—'}</div>
        </div>
        <div>
          <div class="submetric-label">Since Buy</div>
          <div class="submetric-val tabular ${(btcSinceBuyPct ?? 0) >= 0 ? 'pos' : 'neg'}">${btcSinceBuyPct != null ? formatPct(btcSinceBuyPct) : '—'}</div>
        </div>
        <div>
          <div class="submetric-label">BTC 24h</div>
          <div class="submetric-val tabular ${(btc24hPct ?? 0) >= 0 ? 'pos' : 'neg'}">${btc24hPct != null ? formatPct(btc24hPct) : '—'}</div>
        </div>
        <div>
          <div class="submetric-label">BTC 7D</div>
          <div class="submetric-val tabular ${(btc7dPct ?? 0) >= 0 ? 'pos' : 'neg'}">${btc7dPct != null ? formatPct(btc7dPct) : '—'}</div>
        </div>
      </div>
    </div>
  `;

  const chartEl = container.querySelector('#home-chart');
  if (activeHomeChart) activeHomeChart.destroy();
  if (seriesResult.points.length) {
    activeHomeChart = mountAreaChart(chartEl, seriesResult.points, {
      currency: cur,
      fxRate,
      theme: settings.theme
    });
  } else {
    chartEl.innerHTML = `<div class="muted" style="padding:70px 16px;text-align:center;">No price history yet. Tap refresh or add a manual lot.</div>`;
  }
}

export function renderHoldings(container, state) {
  const { portfolio, settings, fxRate, holdingsSearch, holdingsSort, prices, histories, expandedHoldingKey } = state;
  const cur = settings.currency;
  const q = (holdingsSearch || '').trim().toLowerCase();

  let list = [...portfolio.positions];
  if (q) {
    list = list.filter((p) => p.symbol.toLowerCase().includes(q) || p.name.toLowerCase().includes(q));
  }

  list.sort((a, b) => {
    if (holdingsSort === 'pnl') return (b.pnlPct ?? -9999) - (a.pnlPct ?? -9999);
    if (holdingsSort === 'target') return (a.pctToTarget ?? 9e9) - (b.pctToTarget ?? 9e9);
    if (holdingsSort === 'date') return (b.firstBuyMs || 0) - (a.firstBuyMs || 0);
    return b.currentValueINR - a.currentValueINR;
  });

  const btcEntryUsd = settings.btcBenchmarkUSD || 53000;
  const btcNowUsd = prices?.btc?.usd ?? null;
  const btc24hPct = prices?.btc?.change24h ?? 0;
  const btcSinceBuyPct = btcNowUsd && btcEntryUsd > 0 ? ((btcNowUsd - btcEntryUsd) / btcEntryUsd) * 100 : null;
  const vsBtcPct = btcSinceBuyPct != null ? portfolio.totals.totalPnlPct - btcSinceBuyPct : null;

  let btc7dPct = null;
  const btcHist = histories?.btc || [];
  if (btcNowUsd && btcHist.length) {
    const weekAgoSec = Math.floor(Date.now() / 1000) - 7 * 86400;
    const weekPt = btcHist.find((p) => p.time >= weekAgoSec) || btcHist[0];
    if (weekPt?.usd > 0) btc7dPct = ((btcNowUsd - weekPt.usd) / weekPt.usd) * 100;
  }

  const showBtcRow = !q || 'btc'.includes(q) || 'bitcoin'.includes(q);

  container.innerHTML = `
    ${!list.length && !showBtcRow ? `
      <div class="card" style="text-align:center;padding:28px 16px;">
        <div style="font-weight:700;margin-bottom:6px;">No matching holdings</div>
        <div class="muted" style="font-size:13px;">Try clearing your search below.</div>
      </div>
    ` : `
      <div class="holdings-list">
        ${list.map((p) => {
          const pnlCls = (p.pnlINR ?? 0) >= 0 ? 'pos' : 'neg';
          const multPct = Math.min(100, (p.currentMult / (settings.targetMultiple || 20)) * 100);
          const isOpen = expandedHoldingKey === p.tokenKey;
          return `
            <div class="holding-row-wrap">
              <div class="holding-row" data-toggle-holding="${escapeHtml(p.tokenKey)}">
                <div class="hr-line1">
                  <div class="hr-left1">
                    <span class="hr-sym">${escapeHtml(p.symbol)}</span>
                    <span class="hr-price tabular">${formatMoney(p.currentPriceINR, cur, fxRate)}</span>
                    <span class="hr-24h tabular ${p.change24hPct >= 0 ? 'pos' : 'neg'}">${formatPct(p.change24hPct)}</span>
                  </div>
                  <div class="hr-val tabular">${formatMoney(p.currentValueINR, cur, fxRate)}</div>
                </div>
                <div class="hr-line2 tabular">
                  Avg ${p.avgBuyINR > 0 ? formatMoney(p.avgBuyINR, cur, fxRate) : '—'} (Inv ${formatMoney(p.totalInvestedINR, cur, fxRate, { compact: true })})
                </div>
                <div class="hr-line3">
                  <span class="tabular ${pnlCls}">
                    ${p.pnlPct != null ? `${formatPct(p.pnlPct)} (${formatMoney(p.pnlINR, cur, fxRate, { compact: true })})` : 'Avg buy needed'}
                  </span>
                  <span class="hr-mult tabular">${p.currentMult.toFixed(1)}x / ${settings.targetMultiple}x ▾</span>
                </div>
              </div>
              ${isOpen ? `
                <div class="hr-expand">
                  <div class="mini-bar"><div class="mini-bar-fill" style="width:${multPct.toFixed(1)}%"></div></div>
                  <div class="hr-expand-grid tabular">
                    <div><span class="muted">Qty:</span> <strong>${formatQty(p.qty)}</strong></div>
                    <div><span class="muted">${settings.targetMultiple}x:</span> <strong>${p.targetPriceINR > 0 ? formatMoney(p.targetPriceINR, cur, fxRate) : '—'}</strong></div>
                    <div><span class="muted">To Go:</span> <strong>${p.pctToTarget != null ? `+${p.pctToTarget.toFixed(0)}%` : '—'}</strong></div>
                  </div>
                  <div style="display:flex;gap:8px;justify-content:flex-end;">
                    <button class="btn btn-primary btn-sm" data-open-token="${escapeHtml(p.tokenKey)}" type="button">Full Chart &amp; Lots ↗</button>
                  </div>
                </div>
              ` : ''}
            </div>
          `;
        }).join('')}

        ${showBtcRow ? `
          <div class="holding-row-wrap">
            <div class="holding-row" data-toggle-holding="btc">
              <div class="hr-line1">
                <div class="hr-left1">
                  <span class="hr-sym" style="color:var(--accent);">BTC</span>
                  <span class="hr-price tabular">${btcNowUsd ? formatMoney(btcNowUsd * fxRate, cur, fxRate, { decimals: 0 }) : '—'}</span>
                  <span class="hr-24h tabular ${btc24hPct >= 0 ? 'pos' : 'neg'}">${formatPct(btc24hPct)}</span>
                </div>
                <span class="badge badge-info" style="font-size:10px;">Benchmark</span>
              </div>
              <div class="hr-line2 tabular">
                Entry ${formatMoney(btcEntryUsd * fxRate, cur, fxRate, { decimals: 0 })} · 7D ${btc7dPct != null ? formatPct(btc7dPct) : '—'}
              </div>
              <div class="hr-line3">
                <span class="tabular ${(btcSinceBuyPct ?? 0) >= 0 ? 'pos' : 'neg'}">
                  ${btcSinceBuyPct != null ? `${formatPct(btcSinceBuyPct)} since buy` : '—'}
                </span>
                <span class="hr-mult tabular">${vsBtcPct != null ? `${vsBtcPct >= 0 ? '+' : ''}${vsBtcPct.toFixed(2)}% vs Port.` : ''}</span>
              </div>
            </div>
          </div>
        ` : ''}
      </div>
    `}

    <div class="controls-row" style="margin-top:12px;margin-bottom:0;">
      <input id="holdings-search" class="input" type="search" placeholder="Search token…" value="${escapeHtml(holdingsSearch || '')}" />
      <select id="holdings-sort" class="select" aria-label="Sort holdings">
        <option value="value" ${holdingsSort === 'value' ? 'selected' : ''}>Value</option>
        <option value="pnl" ${holdingsSort === 'pnl' ? 'selected' : ''}>P&amp;L %</option>
        <option value="target" ${holdingsSort === 'target' ? 'selected' : ''}>% to ${settings.targetMultiple}x</option>
        <option value="date" ${holdingsSort === 'date' ? 'selected' : ''}>Buy Date</option>
      </select>
    </div>
    <button id="open-binance-temp-btn" class="btn btn-secondary" style="width:100%;margin-top:10px;border-color:var(--border-strong);" type="button">
      Binance Temp Holdings (${formatMoney(computeBinanceTempSummary(settings, state.tempPrices, fxRate).totalINR, cur, fxRate)}) ↗
    </button>
  `;
}

export function renderBinanceTempSheet(sheetBody, state) {
  const { settings, fxRate, tempPrices } = state;
  const cur = settings.currency;
  const summary = computeBinanceTempSummary(settings, tempPrices, fxRate);

  sheetBody.innerHTML = `
    <div class="card" style="padding:12px 14px;margin-bottom:12px;">
      <div style="display:flex;justify-content:space-between;align-items:baseline;">
        <div>
          <div class="muted" style="font-size:11px;text-transform:uppercase;">Binance Temp Total</div>
          <div class="tabular" style="font-size:22px;font-weight:800;">${formatMoney(summary.totalINR, cur, fxRate)}</div>
        </div>
        <div class="tabular ${summary.totalPnlINR >= 0 ? 'pos' : 'neg'}" style="font-weight:700;font-size:13px;">
          PNL: ${formatMoney(summary.totalPnlINR, cur, fxRate)}
        </div>
      </div>
    </div>

    <div class="holdings-list">
      ${summary.rows.map((r) => {
        const pnlCls = r.pnlINR >= 0 ? 'pos' : 'neg';
        const kindBadge = r.kind === 'futures' ? 'Cross 2X' : r.kind === 'alpha' ? 'Alpha' : 'Spot';
        return `
          <div class="holding-row-wrap">
            <div class="holding-row" style="cursor:default;">
              <div class="hr-line1">
                <div class="hr-left1">
                  <span class="hr-sym">${escapeHtml(r.symbol)}</span>
                  <span class="hr-price tabular">${formatMoney(r.priceUsd * fxRate, cur, fxRate)}</span>
                  <span class="hr-24h tabular ${r.change24h >= 0 ? 'pos' : 'neg'}">${formatPct(r.change24h)}</span>
                </div>
                <div class="hr-val tabular">${formatMoney(r.valueINR, cur, fxRate)}</div>
              </div>
              <div class="hr-line2 tabular">
                ${r.kind === 'futures'
                  ? `Margin ${formatMoney((r.marginUsd || 0) * fxRate, cur, fxRate)} · Entry ${formatMoney(r.entryUsd * fxRate, cur, fxRate)}`
                  : `Qty ${formatQty(r.qty)} · Cost ${formatMoney(r.entryUsd * fxRate, cur, fxRate)}`}
              </div>
              <div class="hr-line3">
                <span class="tabular ${pnlCls}">${formatPct(r.pnlPct)} (${formatMoney(r.pnlINR, cur, fxRate)})</span>
                <span style="display:flex;align-items:center;gap:8px;">
                  <span class="badge badge-muted" style="font-size:10px;">${kindBadge}</span>
                  <button class="btn-text" style="padding:2px 6px;min-height:28px;font-size:12px;" data-edit-temp="${escapeHtml(r.id)}" type="button">Edit</button>
                </span>
              </div>
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;
}

export function renderActivity(container, state) {
  const { lots, balances, prices, settings, fxRate } = state;
  const cur = settings.currency;
  const trackFromMs = settings.trackFromDate
    ? new Date(`${settings.trackFromDate}T00:00:00`).getTime()
    : 0;
  const hasBalances = Object.keys(balances || {}).length > 0;
  const visibleLots = lots.filter((l) => {
    if (l.hidden) return false;
    if (l.source === 'manual' || l.edited) return true;
    if (trackFromMs && l.timestamp && l.timestamp < trackFromMs) return false;
    if (hasBalances && !(l.tokenKey.toLowerCase() in balances)) return false;
    return Boolean(prices[l.tokenKey.toLowerCase()]);
  });

  container.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
      <div class="muted" style="font-size:13px;">${visibleLots.length} lot${visibleLots.length === 1 ? '' : 's'} tracked</div>
      <button id="add-lot-btn" class="btn btn-primary btn-sm" type="button">+ Add Lot</button>
    </div>

    ${!visibleLots.length ? `
      <div class="card" style="text-align:center;padding:32px 16px;">
        <div style="font-weight:700;margin-bottom:6px;">No lots yet</div>
        <div class="muted" style="font-size:13px;">On-chain transfers will appear here, or tap + Add Lot to record a purchase manually.</div>
      </div>
    ` : visibleLots.map((l) => `
      <div class="card lot-card">
        <div class="lot-row-top">
          <div>
            <div style="font-weight:700;font-size:15px;">
              ${escapeHtml(l.symbol)} · <span class="tabular">${formatQty(l.qty)}</span>
              ${l.edited ? '<span class="badge badge-info">edited</span>' : ''}
              ${l.needsPrice ? '<span class="badge badge-warn">Needs price</span>' : ''}
              ${l.source === 'manual' ? '<span class="badge badge-muted">manual</span>' : ''}
            </div>
            <div class="muted" style="font-size:12px;margin-top:2px;">
              ${formatDateShort(l.timestamp)} · Buy: ${l.buyPriceINR != null ? formatMoney(l.buyPriceINR, cur, fxRate) : 'Unknown'}
            </div>
            ${l.note ? `<div class="muted" style="font-size:12px;margin-top:2px;">${escapeHtml(l.note)}</div>` : ''}
          </div>
          ${l.txHash ? `<a href="https://etherscan.io/tx/${escapeHtml(l.txHash)}" target="_blank" rel="noopener noreferrer" class="btn-text" style="font-size:12px;white-space:nowrap;flex-shrink:0;">Etherscan ↗</a>` : ''}
        </div>
        <div class="lot-actions">
          <button class="btn btn-secondary btn-sm" data-edit-lot="${escapeHtml(l.id)}" type="button">Edit</button>
          ${l.edited && l.original ? `<button class="btn btn-secondary btn-sm" data-revert-lot="${escapeHtml(l.id)}" type="button">Revert</button>` : ''}
          <button class="btn btn-danger btn-sm" data-delete-lot="${escapeHtml(l.id)}" type="button">${l.source === 'manual' ? 'Delete' : 'Hide'}</button>
        </div>
      </div>
    `).join('')}
  `;
}

export function renderGoals(container, state) {
  const { portfolio, settings, fxRate, whatIfMult } = state;
  const cur = settings.currency;
  const { totals, positions } = portfolio;
  const mult = whatIfMult ?? 5;
  const projectedINR = totals.totalValueINR * mult;

  const r = 50;
  const circ = 2 * Math.PI * r;
  const offset = circ - (totals.goalPct / 100) * circ;

  container.innerHTML = `
    <div class="card">
      <div class="card-header">
        <span class="card-label">Portfolio Goal (${formatMoney(totals.goalINR, cur, fxRate, { compact: true })}) ${infoBtn('goal')}</span>
      </div>
      <div class="ring-wrap">
        <svg class="ring-svg" viewBox="0 0 120 120">
          <circle cx="60" cy="60" r="${r}" fill="none" stroke="var(--bg-input)" stroke-width="10"/>
          <circle cx="60" cy="60" r="${r}" fill="none" stroke="var(--accent)" stroke-width="10"
            stroke-linecap="round" stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}"
            transform="rotate(-90 60 60)"/>
          <text x="60" y="64" text-anchor="middle" fill="var(--text)" font-size="18" font-weight="800">${totals.goalPct.toFixed(1)}%</text>
        </svg>
        <div style="flex:1;min-width:180px;">
          <div class="muted" style="font-size:12px;">Current Value</div>
          <div class="tabular" style="font-size:20px;font-weight:800;">${formatMoney(totals.totalValueINR, cur, fxRate)}</div>
          <div class="muted tabular" style="font-size:13px;margin-top:4px;">
            Needed: ${formatMoney(totals.goalRemainingINR, cur, fxRate, { compact: true })}
            ${totals.multipleNeeded > 0 ? `(${totals.multipleNeeded.toFixed(2)}x)` : ''}
          </div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <span class="card-label">What-If Simulator</span>
        <span class="badge badge-info tabular" id="whatif-mult-label">${mult}x</span>
      </div>
      <input id="whatif-slider" class="slider" type="range" min="1" max="30" step="0.5" value="${mult}" />
      <div style="display:flex;justify-content:space-between;align-items:baseline;margin-top:6px;">
        <span class="muted" style="font-size:13px;">If portfolio goes ${mult}x →</span>
        <strong id="whatif-result" class="tabular" style="font-size:18px;color:var(--green);">
          ${formatMoney(projectedINR, cur, fxRate, { compact: true })}
        </strong>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <span class="card-label">Per-Token ${settings.targetMultiple}x Targets</span>
      </div>
      <div class="table-wrap">
        <table class="data-table tabular">
          <thead>
            <tr>
              <th>Token</th>
              <th>Avg Buy</th>
              <th>${settings.targetMultiple}x Price</th>
              <th>Now</th>
              <th>To Go</th>
            </tr>
          </thead>
          <tbody>
            ${positions.map((p) => `
              <tr data-open-token="${escapeHtml(p.tokenKey)}" style="cursor:pointer;">
                <td style="font-weight:700;">${escapeHtml(p.symbol)}</td>
                <td>${p.avgBuyINR > 0 ? formatMoney(p.avgBuyINR, cur, fxRate) : '—'}</td>
                <td>${p.targetPriceINR > 0 ? formatMoney(p.targetPriceINR, cur, fxRate) : '—'}</td>
                <td>${formatMoney(p.currentPriceINR, cur, fxRate)}</td>
                <td class="${(p.pctToTarget ?? 0) === 0 ? 'pos' : ''}">
                  ${p.pctToTarget != null ? (p.pctToTarget === 0 ? 'Reached!' : `+${p.pctToTarget.toFixed(0)}%`) : '—'}
                </td>
              </tr>
            `).join('') || '<tr><td colspan="5" class="muted" style="text-align:center;">No positions yet</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

export function renderSettings(container, state) {
  const { settings, portfolio } = state;
  const hidden = settings.hiddenTokens || [];

  container.innerHTML = `
    <div class="card">
      <div class="card-header">
        <span class="card-label">Your Dedicated Wallet</span>
        <span class="read-only-pill">Read-Only</span>
      </div>
      <div class="form-group">
        <label class="form-label">Ethereum Mainnet Address</label>
        <div class="input tabular" style="font-size:12px;word-break:break-all;opacity:0.85;">${escapeHtml((settings.wallets || [])[0] || '')}</div>
      </div>
      <div class="form-group">
        <label class="form-label" for="set-track-from">Track Purchases From (excludes older dust)</label>
        <input id="set-track-from" class="input" type="date" value="${escapeHtml(settings.trackFromDate || '2026-12-01')}" />
      </div>
      <div class="form-group">
        <label class="form-label" for="set-btc-entry">BTC Benchmark Price at Purchase (USD)</label>
        <input id="set-btc-entry" class="input tabular" type="number" step="100" value="${settings.btcBenchmarkUSD || 53000}" />
      </div>
      <div class="form-group">
        <label class="form-label" for="set-proxy">Cloudflare Worker Proxy URL (recommended for production)</label>
        <input id="set-proxy" class="input" type="url" placeholder="https://your-worker.workers.dev" value="${escapeHtml(settings.proxyUrl || '')}" />
      </div>
      <div class="form-group">
        <label class="form-label" for="set-etherscan">Optional Etherscan API Key (if not using proxy)</label>
        <input id="set-etherscan" class="input" type="password" placeholder="Leave blank to use Blockscout public fallback" value="${escapeHtml(settings.etherscanKey || '')}" />
      </div>
    </div>

    <div class="card">
      <div class="card-header"><span class="card-label">Preferences &amp; Goals</span></div>
      <div class="form-group">
        <label class="form-label" for="set-goal">Portfolio Goal (INR)</label>
        <input id="set-goal" class="input tabular" type="number" step="100000" value="${settings.goalINR}" />
      </div>
      <div class="form-group">
        <label class="form-label" for="set-mult">Per-Token Target Multiple (default 20x)</label>
        <input id="set-mult" class="input tabular" type="number" min="1" step="1" value="${settings.targetMultiple}" />
      </div>
      <div class="form-group">
        <label class="form-label" for="set-refresh">Auto-Refresh Interval (seconds)</label>
        <input id="set-refresh" class="input tabular" type="number" min="15" step="15" value="${settings.refreshSec}" />
      </div>
      <div class="form-group">
        <label class="form-label" for="set-theme">Theme</label>
        <select id="set-theme" class="input">
          <option value="dark" ${settings.theme === 'dark' ? 'selected' : ''}>Dark (Default)</option>
          <option value="light" ${settings.theme === 'light' ? 'selected' : ''}>Light</option>
        </select>
      </div>
      <button id="save-settings-btn" class="btn btn-primary" style="width:100%;" type="button">Save Settings</button>
    </div>

    <div class="card">
      <div class="card-header"><span class="card-label">Hidden &amp; Filtered Tokens</span></div>
      ${hidden.length ? hidden.map((addr) => `
        <div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid var(--border);">
          <span class="muted" style="font-size:12px;">${escapeHtml(addr)}</span>
          <button class="btn btn-secondary btn-sm" data-unhide-token="${escapeHtml(addr)}" type="button">Show</button>
        </div>
      `).join('') : '<div class="muted" style="font-size:13px;">No manually hidden tokens.</div>'}
      ${portfolio.filteredSpam.length ? `<div class="muted" style="font-size:12px;margin-top:8px;">Auto-filtered ${portfolio.filteredSpam.length} unpriced/spam token(s).</div>` : ''}
    </div>

    <div class="card">
      <div class="card-header"><span class="card-label">Backup &amp; Cache</span></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button id="export-json-btn" class="btn btn-secondary" type="button">Export JSON</button>
        <label class="btn btn-secondary" style="cursor:pointer;">
          Import JSON
          <input id="import-json-input" type="file" accept="application/json" hidden />
        </label>
        <button id="clear-cache-btn" class="btn btn-danger" type="button">Clear Cache</button>
      </div>
    </div>
  `;
}

export function renderTokenDetailSheet(sheetBody, pos, state, rangeId = '1M') {
  const { settings, fxRate } = state;
  const cur = settings.currency;
  const nowSec = Math.floor(Date.now() / 1000);
  const rangeObj = RANGES.find((r) => r.id === rangeId) || RANGES[2];
  const startSec = rangeId === 'SINCE_BUY'
    ? Math.floor((pos.firstBuyMs || Date.now()) / 1000)
    : rangeId === 'ALL'
      ? 0
      : nowSec - rangeObj.seconds;

  const filteredPts = (pos.history || []).filter((p) => p.time >= startSec);
  const pts = filteredPts.length ? filteredPts : (pos.history || []);
  const firstUsd = pts[0]?.usd ?? pos.currentPriceUSD;
  const rangeChangePct = firstUsd > 0 ? ((pos.currentPriceUSD - firstUsd) / firstUsd) * 100 : 0;
  const dd = computeDrawdowns(pts, pos.firstBuyMs, pos.currentPriceUSD, pos.avgBuyUSD);
  const daysHeld = Math.max(1, Math.floor((Date.now() - (pos.firstBuyMs || Date.now())) / 86400000));

  // Period strip returns (1D, 1W, 1M, 1Y)
  const calcPeriodReturn = (secs) => {
    const cutoff = nowSec - secs;
    const pt = (pos.history || []).find((p) => p.time >= cutoff);
    if (!pt || !pt.usd) return null;
    return ((pos.currentPriceUSD - pt.usd) / pt.usd) * 100;
  };
  const periods = [
    { label: 'Daily', pct: pos.change24hPct },
    { label: 'Weekly', pct: calcPeriodReturn(7 * 86400) },
    { label: 'Monthly', pct: calcPeriodReturn(30 * 86400) },
    { label: 'Yearly', pct: calcPeriodReturn(365 * 86400) }
  ];

  sheetBody.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:10px;">
      <div>
        <div class="tabular" style="font-size:26px;font-weight:800;">${formatMoney(pos.currentPriceINR, cur, fxRate)}</div>
        <div class="tabular ${pos.change24hPct >= 0 ? 'pos' : 'neg'}" style="font-size:13px;font-weight:600;">
          24h: ${formatPct(pos.change24hPct)}
        </div>
      </div>
      <div class="badge badge-info tabular" style="font-size:13px;padding:6px 10px;">
        ${pos.currentMult.toFixed(2)}x of ${settings.targetMultiple}x
      </div>
    </div>

    <div class="chip-bar" id="detail-range-bar">
      ${RANGES.map((r) => `<button class="chip ${r.id === rangeId ? 'active' : ''}" data-detail-range="${r.id}" type="button">${r.label}</button>`).join('')}
    </div>
    <div id="detail-chart" class="chart-box tall"></div>

    <div class="period-stats-grid">
      <div class="stat-tile">
        <div class="stat-tile-label">Range Change</div>
        <div class="stat-tile-value tabular ${rangeChangePct >= 0 ? 'pos' : 'neg'}">${formatPct(rangeChangePct)}</div>
      </div>
      <div class="stat-tile">
        <div class="stat-tile-label">High / Low</div>
        <div class="stat-tile-value tabular">${formatMoney(dd.highUsd * fxRate, cur, fxRate)} / ${formatMoney(dd.lowUsd * fxRate, cur, fxRate)}</div>
      </div>
      <div class="stat-tile">
        <div class="stat-tile-label">DD from Buy ${infoBtn('ddBuy')}</div>
        <div class="stat-tile-value tabular ${(dd.fromBuyPct ?? 0) >= 0 ? 'pos' : 'neg'}">${formatPct(dd.fromBuyPct)}</div>
      </div>
      <div class="stat-tile">
        <div class="stat-tile-label">DD from Peak ${infoBtn('ddPeak')}</div>
        <div class="stat-tile-value tabular ${(dd.fromPeakPct ?? 0) >= 0 ? 'pos' : 'neg'}">${formatPct(dd.fromPeakPct)}</div>
      </div>
      <div class="stat-tile">
        <div class="stat-tile-label">Max Drawdown ${infoBtn('maxDd')}</div>
        <div class="stat-tile-value tabular neg">${formatPct(dd.maxDrawdownPct)}</div>
      </div>
      <div class="stat-tile">
        <div class="stat-tile-label">Days Held</div>
        <div class="stat-tile-value tabular">${daysHeld}d</div>
      </div>
    </div>

    <div style="margin-top:14px;">
      <div class="card-label" style="margin-bottom:8px;">Period Returns</div>
      <div class="h-strip">
        ${periods.map((pr) => {
          const posCls = (pr.pct ?? 0) >= 0 ? 'pos-bg' : 'neg-bg';
          return `
            <div class="return-tile ${posCls}">
              <div style="font-size:11px;font-weight:600;opacity:0.85;">${pr.label}</div>
              <div class="tabular" style="font-size:14px;font-weight:800;margin-top:3px;">${pr.pct != null ? formatPct(pr.pct) : '—'}</div>
            </div>
          `;
        }).join('')}
      </div>
    </div>

    <div style="margin-top:16px;">
      <div class="card-label" style="margin-bottom:8px;">Purchase Lots (${pos.lots.length})</div>
      ${pos.lots.map((l) => {
        const curValINR = l.qty * pos.currentPriceINR;
        const lotBuyINR = l.buyPriceUSD != null ? l.buyPriceUSD * fxRate : l.buyPriceINR;
        const costINR = lotBuyINR != null ? l.qty * lotBuyINR : null;
        const lotPnlPct = costINR > 0 ? ((curValINR - costINR) / costINR) * 100 : null;
        return `
          <div class="card" style="padding:12px;margin-bottom:8px;">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <strong>${formatDateShort(l.timestamp)}</strong>
              <span class="tabular ${lotPnlPct >= 0 ? 'pos' : 'neg'}" style="font-weight:700;">
                ${lotPnlPct != null ? formatPct(lotPnlPct) : 'Needs price'}
              </span>
            </div>
            <div class="muted tabular" style="font-size:12px;margin-top:4px;">
              Qty: ${formatQty(l.qty)} · Buy: ${lotBuyINR != null ? formatMoney(lotBuyINR, cur, fxRate) : '—'} · Now: ${formatMoney(curValINR, cur, fxRate)}
            </div>
            ${l.txHash ? `<a href="https://etherscan.io/tx/${escapeHtml(l.txHash)}" target="_blank" rel="noopener noreferrer" class="btn-text" style="padding:4px 0;font-size:12px;">View on Etherscan ↗</a>` : ''}
          </div>
        `;
      }).join('')}
    </div>
  `;

  const chartEl = sheetBody.querySelector('#detail-chart');
  if (activeDetailChart) activeDetailChart.destroy();
  if (pts.length) {
    const markers = pos.lots
      .filter((l) => l.timestamp)
      .map((l) => ({ time: Math.floor(l.timestamp / 1000) }));
    activeDetailChart = mountAreaChart(chartEl, pts, {
      currency: cur,
      fxRate,
      theme: settings.theme,
      avgBuyPrice: pos.avgBuyINR,
      targetPrice: pos.targetPriceINR,
      markers
    });
  } else {
    chartEl.innerHTML = `<div class="muted" style="padding:80px 16px;text-align:center;">No historical chart data for this token.</div>`;
  }
}

export function renderLotFormSheet(sheetBody, lot = null, currency = 'INR', fxRate = 85) {
  const isEdit = Boolean(lot);
  const priceVal = lot
    ? currency === 'USD'
      ? lot.buyPriceUSD ?? ''
      : lot.buyPriceINR ?? ''
    : '';

  sheetBody.innerHTML = `
    <form id="lot-form" novalidate>
      <div class="form-group">
        <label class="form-label" for="lf-symbol">Token Symbol *</label>
        <input id="lf-symbol" class="input" type="text" required placeholder="e.g. ETH, LINK, PEPE" value="${escapeHtml(lot?.symbol || '')}" ${isEdit && lot.source === 'onchain' ? 'readonly' : ''} />
      </div>
      <div class="form-group">
        <label class="form-label" for="lf-contract">Contract Address (leave blank for ETH)</label>
        <input id="lf-contract" class="input" type="text" placeholder="0x..." value="${escapeHtml(lot?.contractAddress || '')}" ${isEdit && lot.source === 'onchain' ? 'readonly' : ''} />
      </div>
      <div class="form-group">
        <label class="form-label" for="lf-qty">Quantity *</label>
        <input id="lf-qty" class="input tabular" type="number" step="any" min="0" required value="${lot?.qty ?? ''}" />
      </div>
      <div class="form-group">
        <label class="form-label" for="lf-price">Buy Price per Token (${currency})</label>
        <input id="lf-price" class="input tabular" type="number" step="any" min="0" placeholder="Leave blank if unknown" value="${priceVal}" />
      </div>
      <div class="form-group">
        <label class="form-label" for="lf-date">Purchase Date &amp; Time *</label>
        <input id="lf-date" class="input" type="datetime-local" required value="${formatDateInput(lot?.timestamp)}" />
      </div>
      <div class="form-group">
        <label class="form-label" for="lf-note">Note</label>
        <input id="lf-note" class="input" type="text" placeholder="e.g. Bought on Binance, moved to cold wallet" value="${escapeHtml(lot?.note || '')}" />
      </div>
      <div id="lf-error" class="form-error hidden"></div>
      <button class="btn btn-primary" style="width:100%;margin-top:8px;" type="submit">
        ${isEdit ? 'Save Changes' : 'Add Lot'}
      </button>
    </form>
  `;
}
