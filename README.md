# VaultPulse — Personal Crypto Wallet Tracker

Mobile-first, strictly **read-only** Ethereum wallet tracker PWA built with zero build steps (vanilla ES modules + TradingView Lightweight Charts + IndexedDB).

## Features
- **Read-Only Security**: Tracks `0x35D8a5C54471AA3bebc6502166435FBb8C88c664` (or any Ethereum address in Settings) without wallet connections, private keys, or signing.
- **Live Updates**: Auto-refreshes prices every 60 seconds (configurable), supports pull-to-refresh on mobile, and shows `Last updated hh:mm:ss`.
- **On-Chain & Manual Lots (CRUD)**: Detects ERC-20 & ETH transfers, estimates swap buy prices, flags unknown lots as `Needs price`, and lets you add, edit, hide, or revert lots in IndexedDB.
- **INR (₹) & USD ($) Toggle**: Indian number formatting (`₹1,23,45,678` / `₹1.23 Cr`) with daily USD→INR FX caching.
- **Goals & Drawdowns**: Tracks progress toward `₹3,00,00,000` (₹3 Cr) and per-token `20x` targets, plus Drawdown from Buy, Drawdown from Peak, and Max Drawdown.
- **PWA**: Installable on Android Chrome and iOS Safari with offline cached data banner and JSON export/import backup.

## Local Development
Serve the folder over HTTP (required for ES modules & Service Worker):

```bash
npx serve .
# or
python -m http.server 8080
```

## Deploying the Cloudflare Worker Proxy (Recommended)
To keep API keys out of the browser and cache responses for 45 seconds:

```bash
cd worker
npx wrangler secret put ETHERSCAN_API_KEY
npx wrangler secret put COINGECKO_API_KEY
npx wrangler deploy
```

Paste the deployed Worker URL into **Settings → Cloudflare Worker Proxy URL** in the app.
