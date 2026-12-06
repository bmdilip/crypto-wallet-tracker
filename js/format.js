/**
 * Formatting helpers: Indian numbering (₹1,23,45,678 / ₹1.23 Cr / ₹12.4 L),
 * USD formatting, percentages, dates, and compact token quantities.
 */

export function formatINR(amount, { compact = false, decimals = 0 } = {}) {
  if (amount == null || Number.isNaN(amount)) return '—';
  const sign = amount < 0 ? '-' : '';
  const abs = Math.abs(amount);

  if (compact) {
    if (abs >= 1e7) return `${sign}₹${(abs / 1e7).toFixed(2)} Cr`;
    if (abs >= 1e5) return `${sign}₹${(abs / 1e5).toFixed(2)} L`;
    if (abs >= 1e3) return `${sign}₹${(abs / 1e3).toFixed(1)}K`;
  }

  const formatted = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  }).format(abs);
  return `${sign}₹${formatted}`;
}

export function formatUSD(amount, { compact = false, decimals = 2 } = {}) {
  if (amount == null || Number.isNaN(amount)) return '—';
  const sign = amount < 0 ? '-' : '';
  const abs = Math.abs(amount);

  if (compact) {
    if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
    if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  }

  const d = abs > 0 && abs < 0.01 ? 6 : abs > 0 && abs < 1 ? 4 : decimals;
  const formatted = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: d,
    maximumFractionDigits: d
  }).format(abs);
  return `${sign}$${formatted}`;
}

export function formatMoney(amountINR, currency = 'INR', fxRate = 85, opts = {}) {
  if (amountINR == null || Number.isNaN(amountINR)) return '—';
  if (currency === 'USD') {
    const usd = fxRate > 0 ? amountINR / fxRate : 0;
    return formatUSD(usd, opts);
  }
  const abs = Math.abs(amountINR);
  const decimals = opts.decimals ?? (abs > 0 && abs < 1 ? 4 : abs < 100 ? 2 : 0);
  return formatINR(amountINR, { ...opts, decimals });
}

export function formatPct(pct, { showSign = true } = {}) {
  if (pct == null || Number.isNaN(pct)) return '—';
  const sign = showSign && pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(2)}%`;
}

export function formatQty(qty) {
  if (qty == null || Number.isNaN(qty)) return '0';
  if (qty >= 1000) return new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(qty);
  if (qty >= 1) return qty.toLocaleString('en-US', { maximumFractionDigits: 4 });
  return qty.toPrecision(4);
}

export function formatTimeHMS(ts) {
  if (!ts) return '--:--:--';
  const d = new Date(ts);
  return d.toLocaleTimeString('en-GB', { hour12: false });
}

export function formatDateShort(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });
}

export function formatDateInput(ts) {
  const d = ts ? new Date(ts) : new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
