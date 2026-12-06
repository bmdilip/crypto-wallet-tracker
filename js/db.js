/**
 * IndexedDB persistence layer for VaultPulse:
 * - settings (wallets, currency, goalINR, targetMultiple, refreshSec, theme, proxyUrl, hiddenTokens)
 * - lots (on-chain detected + manual edits/additions)
 * - cache (prices, market charts, FX rate, wallet txs)
 */

const DB_NAME = 'vaultpulse_db';
const DB_VERSION = 1;

export const DEFAULT_WALLET = '0x35D8a5C54471AA3bebc6502166435FBb8C88c664';
export const DEFAULT_TRACK_FROM = '2026-12-01';
export const DEFAULT_BTC_BENCHMARK_USD = 53000;

export const DEFAULT_BINANCE_TEMP = [
  { id: 'bt_act', kind: 'spot', symbol: 'ACT', name: 'Act I : The AI Prophecy', qty: 110591.1981, entryUsd: 0.00671, lastUsd: 0.01035, change24h: 0 },
  { id: 'bt_usdt', kind: 'spot', symbol: 'USDT', name: 'TetherUS', qty: 1099.1717, entryUsd: 1.0, lastUsd: 1.0, change24h: 0 },
  { id: 'bt_velvet', kind: 'alpha', symbol: 'VELVET', name: 'Velvet (Alpha)', qty: 11250.234864, entryUsd: 0.066561, lastUsd: 0.070402, change24h: 5.77 },
  { id: 'bt_gua', kind: 'alpha', symbol: 'GUA', name: 'SUPERFORTUNE (Alpha)', qty: 25694.27031, entryUsd: 0.029119, lastUsd: 0.030756, change24h: 5.62 },
  { id: 'bt_ake', kind: 'futures', symbol: 'AKEUSDT', name: 'AKE Perp 2X', qty: 2179008, marginUsd: 549.10, entryUsd: 0.000448, lastUsd: 0.0005040, change24h: 20.86 },
  { id: 'bt_river', kind: 'futures', symbol: 'RIVERUSDT', name: 'RIVER Perp 2X', qty: 1960.14, marginUsd: 487.38, entryUsd: 0.5098, lastUsd: 0.496948, change24h: 0 }
];

export const DEFAULT_SETTINGS = {
  id: 'user_settings',
  wallets: [DEFAULT_WALLET],
  trackFromDate: DEFAULT_TRACK_FROM,
  btcBenchmarkUSD: DEFAULT_BTC_BENCHMARK_USD,
  currency: 'USD',
  goalINR: 30000000, // ₹3 Crore
  targetMultiple: 20,
  refreshSec: 60,
  theme: 'dark',
  proxyUrl: '',
  etherscanKey: '',
  hiddenTokens: ['eth'],
  binanceTemp: DEFAULT_BINANCE_TEMP
};

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('lots')) {
        const store = db.createObjectStore('lots', { keyPath: 'id' });
        store.createIndex('tokenKey', 'tokenKey', { unique: false });
      }
      if (!db.objectStoreNames.contains('cache')) {
        db.createObjectStore('cache', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore(storeName, mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    const result = fn(store);
    tx.oncomplete = () => resolve(result?.result ?? result);
    tx.onerror = () => reject(tx.error);
  });
}

export async function getSettings() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('settings', 'readonly');
    const req = tx.objectStore('settings').get('user_settings');
    req.onsuccess = () => {
      resolve({ ...DEFAULT_SETTINGS, ...(req.result || {}) });
    };
    req.onerror = () => reject(req.error);
  });
}

export async function saveSettings(settings) {
  const merged = { ...DEFAULT_SETTINGS, ...settings, id: 'user_settings' };
  await withStore('settings', 'readwrite', (s) => s.put(merged));
  return merged;
}

export async function getAllLots() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('lots', 'readonly');
    const req = tx.objectStore('lots').getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

export async function putLot(lot) {
  await withStore('lots', 'readwrite', (s) => s.put(lot));
  return lot;
}

export async function putLotsBulk(lots) {
  if (!lots.length) return;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('lots', 'readwrite');
    const store = tx.objectStore('lots');
    for (const lot of lots) store.put(lot);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteLot(id) {
  await withStore('lots', 'readwrite', (s) => s.delete(id));
}

export async function getCache(key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('cache', 'readonly');
    const req = tx.objectStore('cache').get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

export async function setCache(key, value) {
  await withStore('cache', 'readwrite', (s) =>
    s.put({ key, value, updatedAt: Date.now() })
  );
}

export async function clearAllCache() {
  await withStore('cache', 'readwrite', (s) => s.clear());
}

export async function exportBackup() {
  const [settings, lots] = await Promise.all([getSettings(), getAllLots()]);
  return {
    app: 'VaultPulse',
    version: 1,
    exportedAt: new Date().toISOString(),
    settings,
    lots
  };
}

export async function importBackup(data) {
  if (!data || !Array.isArray(data.lots)) {
    throw new Error('Invalid backup JSON format');
  }
  if (data.settings) {
    await saveSettings(data.settings);
  }
  const db = await openDB();
  await new Promise((resolve, reject) => {
    const tx = db.transaction('lots', 'readwrite');
    const store = tx.objectStore('lots');
    store.clear();
    for (const lot of data.lots) {
      if (lot && lot.id) store.put(lot);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
