/**
 * Charting helpers using TradingView Lightweight Charts (with clean SVG sparkline fallback).
 */

export function renderSparklineSVG(points, isPositive = true) {
  if (!points || points.length < 2) {
    return `<svg class="sparkline-svg" viewBox="0 0 82 28"><line x1="2" y1="14" x2="80" y2="14" stroke="currentColor" stroke-opacity="0.25" stroke-width="1.5"/></svg>`;
  }
  const slice = points.slice(-24);
  const vals = slice.map((p) => p.usd ?? p.value ?? 0);
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const span = max - min || 1;
  const coords = vals.map((v, i) => {
    const x = 2 + (i / (vals.length - 1)) * 78;
    const y = 25 - ((v - min) / span) * 22;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const stroke = isPositive ? 'var(--green)' : 'var(--red)';
  return `<svg class="sparkline-svg" viewBox="0 0 82 28" aria-hidden="true">
    <polyline fill="none" stroke="${stroke}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" points="${coords.join(' ')}"/>
  </svg>`;
}

export function mountAreaChart(container, points, {
  currency = 'INR',
  fxRate = 85,
  theme = 'dark',
  avgBuyPrice = null,
  targetPrice = null,
  markers = []
} = {}) {
  if (!container) return null;
  container.innerHTML = '';

  const LWC = window.LightweightCharts;
  if (!LWC) {
    container.innerHTML = `<div class="muted" style="padding:24px;text-align:center;">Chart library loading…</div>`;
    return null;
  }

  const istTimeFmt = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
  const istTickTimeFmt = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
  const istTickDateFmt = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short'
  });

  const isDark = theme !== 'light';
  const chart = LWC.createChart(container, {
    width: container.clientWidth,
    height: container.clientHeight || 220,
    layout: {
      background: { type: 'solid', color: 'transparent' },
      textColor: isDark ? '#94a3b8' : '#475569',
      fontFamily: 'Inter, system-ui, sans-serif'
    },
    localization: {
      timeFormatter: (unixSec) => `${istTimeFmt.format(new Date(unixSec * 1000))} IST`
    },
    grid: {
      vertLines: { color: isDark ? 'rgba(148,163,184,0.08)' : 'rgba(15,23,42,0.06)' },
      horzLines: { color: isDark ? 'rgba(148,163,184,0.08)' : 'rgba(15,23,42,0.06)' }
    },
    rightPriceScale: {
      borderVisible: false,
      scaleMargins: { top: 0.12, bottom: 0.12 }
    },
    timeScale: {
      borderVisible: false,
      timeVisible: true,
      secondsVisible: false,
      tickMarkFormatter: (unixSec, tickMarkType) => {
        const d = new Date(unixSec * 1000);
        // TickMarkType 3 = Time, 4 = TimeWithSeconds
        if (tickMarkType >= 3) return istTickTimeFmt.format(d);
        return istTickDateFmt.format(d);
      }
    },
    crosshair: {
      horzLine: { labelBackgroundColor: '#f0b90b' },
      vertLine: { labelBackgroundColor: '#f0b90b' }
    },
    handleScroll: { vertTouchDrag: false },
    handleScale: { axisPressedMouseMove: true, pinch: true }
  });

  const series = chart.addAreaSeries({
    lineColor: '#f0b90b',
    topColor: 'rgba(240, 185, 11, 0.30)',
    bottomColor: 'rgba(240, 185, 11, 0.02)',
    lineWidth: 2,
    priceFormat: {
      type: 'custom',
      formatter: (val) => {
        if (currency === 'USD') {
          return val >= 1000 ? `$${(val / 1000).toFixed(1)}K` : `$${val.toFixed(val < 1 ? 4 : 2)}`;
        }
        if (val >= 1e7) return `₹${(val / 1e7).toFixed(2)}Cr`;
        if (val >= 1e5) return `₹${(val / 1e5).toFixed(2)}L`;
        return `₹${Math.round(val).toLocaleString('en-IN')}`;
      }
    }
  });

  const data = (points || []).map((p) => {
    const raw = p.value != null ? p.value : p.usd * fxRate;
    const displayVal = currency === 'USD' ? raw / fxRate : raw;
    return { time: p.time, value: Number(displayVal.toFixed(6)) };
  });

  if (data.length) {
    series.setData(data);
    chart.timeScale().fitContent();
  }

  if (avgBuyPrice != null && avgBuyPrice > 0) {
    const lineVal = currency === 'USD' ? avgBuyPrice / fxRate : avgBuyPrice;
    series.createPriceLine({
      price: lineVal,
      color: '#f59e0b',
      lineWidth: 1,
      lineStyle: LWC.LineStyle.Dashed,
      axisLabelVisible: true,
      title: 'Avg Buy'
    });
  }

  if (targetPrice != null && targetPrice > 0) {
    const lineVal = currency === 'USD' ? targetPrice / fxRate : targetPrice;
    series.createPriceLine({
      price: lineVal,
      color: '#22c55e',
      lineWidth: 1,
      lineStyle: LWC.LineStyle.Dotted,
      axisLabelVisible: true,
      title: '20x Goal'
    });
  }

  if (markers.length && data.length) {
    const validMarkers = markers
      .map((m) => ({
        time: m.time,
        position: 'belowBar',
        color: '#22c55e',
        shape: 'arrowUp',
        text: 'Buy'
      }))
      .sort((a, b) => a.time - b.time);
    series.setMarkers(validMarkers);
  }

  const ro = new ResizeObserver(() => {
    if (container.clientWidth > 0) {
      chart.applyOptions({ width: container.clientWidth });
    }
  });
  ro.observe(container);

  return {
    destroy() {
      ro.disconnect();
      chart.remove();
    }
  };
}
