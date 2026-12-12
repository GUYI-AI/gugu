/** Manual integration proof: pnpm exec tsx <this file> <checksum-verified Chrome 155 binary> [scratch dir]. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chromium, type Page } from 'playwright-core';
import { clearStandaloneChrome155Data } from './standalone-chrome155-data-removal';
import { CHROME155_LAYOUT, readChrome155ProfileKeys } from './standalone-chrome155-profile-data';

const [binary, scratch = tmpdir()] = process.argv.slice(2);
if (!binary) throw new Error('Pass the checksum-verified Chrome for Testing 155 executable');
const profile = await mkdtemp(path.join(scratch, 'chrome155-proof-'));
let hits = 0;
function localOrigin(storage: 'local' | 'quota') {
  const server = createServer((req, res) => {
    if (storage === 'quota' && req.url === '/cached') {
      hits++;
      res.writeHead(200, { 'Cache-Control': 'public, max-age=3600', 'Content-Type': 'image/svg+xml' });
      res.end('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
      return;
    }
    res.end('<!doctype html><title>Synthetic Chrome 155 storage fixture</title>');
  });
  return {
    listen: async () => {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      assert(address && typeof address === 'object');
      return 'http://127.0.0.1:' + address.port + '/';
    },
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}
const local = localOrigin('local');
const quota = localOrigin('quota');
const closedUrl = await local.listen();
const quotaUrl = await quota.listen();
const launch = () => chromium.launchPersistentContext(profile, {
  executablePath: binary, chromiumSandbox: true, headless: true,
  args: process.platform === 'darwin' ? ['--use-mock-keychain'] : [],
});

function loadCachedImage(page: Page): Promise<void> {
  return page.evaluate(() => new Promise<void>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('The synthetic cache image did not load'));
    image.src = '/cached';
  }));
}

function quotaOmitsClosedOrigin(): boolean {
  const db = new DatabaseSync(path.join(profile, 'Default/WebStorage/QuotaManager'), { readOnly: true });
  try {
    return !db.prepare('SELECT storage_key FROM buckets WHERE storage_key = ?').get(closedUrl);
  } finally { db.close(); }
}

function historyKept(): boolean {
  const db = new DatabaseSync(path.join(profile, 'Default/History'), { readOnly: true });
  try { return !!db.prepare('SELECT url FROM urls WHERE url = ?').get(quotaUrl); }
  finally { db.close(); }
}

try {
  const seed = await launch();
  try {
    const page = seed.pages()[0] ?? await seed.newPage();
    const host = await seed.newCDPSession(page);
    assert.equal((await host.send('Browser.getVersion')).product, 'Chrome/' + CHROME155_LAYOUT);
    await page.goto(closedUrl);
    await page.evaluate(() => localStorage.setItem('closed-only', 'synthetic'));
    await page.goto(quotaUrl);
    await page.evaluate(async () => {
      localStorage.setItem('live', 'synthetic');
      document.cookie = 'fixture_cookie=preserve; SameSite=Lax; Max-Age=3600';
      await (await caches.open('fixture-cache')).put('/item', new Response('synthetic'));
      await new Promise<void>((resolve, reject) => {
        const db = indexedDB.open('fixture-db', 1);
        db.onupgradeneeded = () => db.result.createObjectStore('fixture');
        db.onerror = () => reject(db.error);
        db.onsuccess = () => { db.result.close(); resolve(); };
      });
    });
    await loadCachedImage(page);
  } finally { await seed.close(); }
  assert(quotaOmitsClosedOrigin(), 'the closed-origin fixture was not localStorage-only');
  assert((await readChrome155ProfileKeys(profile, CHROME155_LAYOUT, scratch)).includes(closedUrl));
  assert(historyKept());
  const hitsBefore = hits;

  await clearStandaloneChrome155Data({
    directoryFor: () => profile,
    resetProfile: async (_partition, clean) => clean(async operation => {
      const context = await launch();
      try {
        const host = await context.newCDPSession(context.pages()[0] ?? await context.newPage());
        await operation((method, params, signal) => {
          signal?.throwIfAborted();
          if (method === 'Network.clearBrowserCache') return host.send('Network.clearBrowserCache');
          if (method === 'Network.clearBrowserCookies') return host.send('Network.clearBrowserCookies');
          const { storageKey, storageTypes } = params ?? {};
          if (method === 'Storage.clearDataForStorageKey' && typeof storageKey === 'string' && typeof storageTypes === 'string') {
            return host.send('Storage.clearDataForStorageKey', { storageKey, storageTypes });
          }
          throw new Error('Unexpected command in the synthetic Chrome fixture');
        });
      } finally { await context.close(); }
    }),
  }, 'persist:gugu-browser-profile-fixture', 'siteData', CHROME155_LAYOUT);

  const restarted = await launch();
  try {
    const page = restarted.pages()[0] ?? await restarted.newPage();
    await page.goto(closedUrl);
    assert.equal(await page.evaluate(() => localStorage.getItem('closed-only')), null);
    await page.goto(quotaUrl);
    const after = await page.evaluate(async () => ({
      local: localStorage.getItem('live'),
      cacheStorage: await caches.keys(),
      databases: (await indexedDB.databases()).length,
      cookieKept: document.cookie.includes('fixture_cookie=preserve'),
    }));
    assert.deepEqual(after, { local: null, cacheStorage: [], databases: 0, cookieKept: true });
    await loadCachedImage(page);
    assert.equal(hits, hitsBefore, 'siteData cleared the HTTP cache');
  } finally { await restarted.close(); }
  assert(historyKept(), 'siteData cleared the history');
  console.log(JSON.stringify({ chrome: CHROME155_LAYOUT, closedLocalStorageOnlyFoundAndCleared: true,
    localStorageCleared: true, indexedDbCleared: true, cacheStorageCleared: true,
    httpCacheKept: true, cookiesKept: true, historyKept: true, scope: 'synthetic loopback only' }));
} finally {
  await Promise.all([local.close(), quota.close()]);
  await rm(profile, { recursive: true, force: true });
}
