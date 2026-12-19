import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getCookies } from '@steipete/sweet-cookie';
import { describe, expect, it } from 'vitest';
import {
  chromiumProfileOption,
  chromiumUserDataRoot,
  classifyCookieReadFailure,
  cookieSourceForBrowserName,
  lastUsedChromiumProfile,
  partialReadFailure,
  excludedPartitionedCount,
  fromElectronCookie,
  toCdpCookie,
} from './browser-cookie-mapping';

describe('#7191 认出默认浏览器是哪一家', () => {
  it.each([
    ['Google Chrome', { backend: 'chrome', chromium: 'chrome' }],
    ['Microsoft Edge', { backend: 'edge' }],
    ['Brave Browser', { backend: 'chrome', chromium: 'brave' }],
    ['Arc', { backend: 'chrome', chromium: 'arc' }],
    ['Firefox', { backend: 'firefox' }],
    ['Safari', { backend: 'safari' }],
    ['Chromium', { backend: 'chrome', chromium: 'chromium' }],
  ])('%s', (name, source) => {
    expect(cookieSourceForBrowserName(name)).toEqual(source);
  });

  it('认不出的不猜', () => {
    expect(cookieSourceForBrowserName('Orion')).toBeNull();
    expect(cookieSourceForBrowserName('')).toBeNull();
  });

  it('读哪个 Chromium 配置:Windows 上一律给完整路径,认不出目录的不读(❌ 把 Chrome 的登录当成它的)', () => {
    const brave = { backend: 'chrome', chromium: 'brave' } as const;
    expect(chromiumProfileOption(brave, 'darwin', '/r', 'Profile 1')).toEqual({ chromeProfile: 'Profile 1' });
    expect(chromiumProfileOption(brave, 'win32', 'C:\\L\\Brave\\User Data', 'Profile 1')).toEqual({
      chromeProfile: 'C:\\L\\Brave\\User Data\\Profile 1',
    });
    expect(chromiumProfileOption({ backend: 'chrome', chromium: 'chrome' }, 'win32', 'C:\\G', null)).toEqual({ chromeProfile: 'C:\\G\\Default' });
    expect(chromiumProfileOption({ backend: 'chrome', chromium: 'arc' }, 'win32', null, null)).toBeNull();
    expect(chromiumProfileOption({ backend: 'edge' }, 'win32', 'C:\\E', 'Profile 2')).toEqual({ edgeProfile: 'Profile 2' });
    expect(chromiumProfileOption({ backend: 'firefox' }, 'win32', null, null)).toEqual({});
  });

  it('Chrome 的用户数据根目录与最近用的配置', () => {
    expect(chromiumUserDataRoot({ backend: 'chrome', chromium: 'chrome' }, 'darwin', { home: '/Users/me' })).toBe(
      '/Users/me/Library/Application Support/Google/Chrome',
    );
    expect(chromiumUserDataRoot({ backend: 'edge' }, 'win32', { home: 'C:\\Users\\me', localAppData: 'C:\\L' })).toBe(
      'C:\\L\\Microsoft\\Edge\\User Data',
    );
    expect(lastUsedChromiumProfile('{"profile":{"last_used":"Profile 2"}}')).toBe('Profile 2');
    expect(lastUsedChromiumProfile('not json')).toBeNull();
  });
});

describe('#7191 读到的 cookie → 独立 Chrome 的 Network.setCookies', () => {
  it('整个域的 cookie 带 domain;只认一个主机的不带(否则会变成整个域都发)', () => {
    expect(toCdpCookie({ name: 'sid', value: 'v', domain: '.example.com', path: '/', secure: true, sameSite: 'Lax' })).toMatchObject({
      url: 'https://example.com/',
      domain: '.example.com',
      sameSite: 'Lax',
      secure: true,
    });
    const hostOnly = toCdpCookie({ name: 'h', value: 'v', domain: 'a.example.com', hostOnly: true });
    expect(hostOnly).not.toHaveProperty('domain');
    expect(hostOnly?.url).toBe('http://a.example.com/');
  });

  it('SameSite=None 与 __Secure- / __Host- 只能落在 https 上;没写 SameSite 就不带', () => {
    expect(toCdpCookie({ name: 'x', value: 'v', domain: 'a.com', sameSite: 'None' })).toMatchObject({ secure: true, sameSite: 'None' });
    expect(toCdpCookie({ name: '__Host-x', value: 'v', domain: 'a.com', hostOnly: true })?.url).toMatch(/^https:/);
    expect(toCdpCookie({ name: 'x', value: 'v', domain: 'a.com' })).not.toHaveProperty('sameSite');
  });

  it('没有过期时间 = 会话 cookie;没有域名的放不进去,算跳过', () => {
    expect(toCdpCookie({ name: 's', value: 'v', domain: 'a.com' })).not.toHaveProperty('expires');
    expect(toCdpCookie({ name: 's', value: 'v', domain: 'a.com', expires: 1_900_000_000 })?.expires).toBe(1_900_000_000);
    expect(toCdpCookie({ name: 's', value: 'v' })).toBeNull();
    // A partitioned (CHIPS) cookie written without its partition key would become an ordinary third-party cookie.
    expect(toCdpCookie({ name: 'chip', value: 'v', domain: 'embed.test', secure: true, sameSite: 'None', partitioned: true })).toBeNull();
  });

  it('读失败的原因归成用户能照做的那一种', () => {
    expect(classifyCookieReadFailure(['Failed to read macOS Keychain (Chrome Safe Storage): denied'])).toBe('keychain');
    expect(classifyCookieReadFailure(['3 cookies use v20 app-bound encryption'])).toBe('app-bound');
    expect(classifyCookieReadFailure(['EPERM: operation not permitted'])).toBe('disk-access');
    expect(classifyCookieReadFailure(['weird'])).toBe('other');
  });

  it('只读出一部分:新加密锁着的那部分要说出来;只是分区 cookie 不导,不算(sweet-cookie 的原话)', () => {
    const v20 = '12 Chromium cookie(s) use v20 App-Bound Encryption and could not be decrypted. Use the extension exporter or Chrome DevTools Protocol for those cookies.';
    const partitioned = '3 partitioned Chromium cookie(s) were excluded because replay cannot preserve their partition key.';
    expect(partialReadFailure([partitioned, v20])).toBe('app-bound');
    expect(partialReadFailure([partitioned])).toBeNull();
    expect(partialReadFailure([])).toBeNull();
  });

  it('sweet-cookie 自己丢掉的分区 cookie 数出来,算进跳过(Chromium 和 Firefox 的原话)', () => {
    expect(excludedPartitionedCount([
      '3 partitioned Chromium cookie(s) were excluded because replay cannot preserve their partition key.',
      '2 partitioned or container-scoped Firefox cookie(s) were excluded because replay cannot preserve their origin attributes.',
      '12 Chromium cookie(s) use v20 App-Bound Encryption and could not be decrypted.',
    ])).toBe(5);
    expect(excludedPartitionedCount([])).toBe(0);
  });
});

describe('旧 Electron 分区里的 cookie 走同一个映射', () => {
  it('host-only、SameSite、会话与过期时间原样带过去', () => {
    expect(toCdpCookie(fromElectronCookie({
      name: 'sid', value: 'v', domain: '.example.com', path: '/app', secure: true, httpOnly: true,
      session: false, expirationDate: 1_900_000_000, sameSite: 'no_restriction',
    }))).toEqual({
      url: 'https://example.com/app', name: 'sid', value: 'v', domain: '.example.com', path: '/app',
      secure: true, httpOnly: true, expires: 1_900_000_000, sameSite: 'None',
    });
    const hostOnly = toCdpCookie(fromElectronCookie({ name: 'h', value: 'v', domain: 'a.example.com', hostOnly: true, sameSite: 'lax' }));
    expect(hostOnly).toEqual({ url: 'http://a.example.com/', name: 'h', value: 'v', path: '/', secure: false, httpOnly: false, sameSite: 'Lax' });
    expect(toCdpCookie(fromElectronCookie({ name: 'chip', value: 'v', domain: 'embed.test', hostOnly: true, sameSite: 'no_restriction', partitioned: true }))).toBeNull();
    const session = toCdpCookie(fromElectronCookie({ name: 's', value: 'v', domain: 'a.com', session: true, expirationDate: 1, sameSite: 'unspecified' }));
    expect(session).not.toHaveProperty('expires');
    expect(session).not.toHaveProperty('sameSite');
  });
});

/**
 * 真读一次(补丁之后的 sweet-cookie):来源写 `https://*` 就是整个配置的全部站点。
 * 用 Firefox 的库造数据 —— 它的值不加密,读的时候不碰钥匙串,测试里不会弹系统授权框。
 */
describe('#7191 sweet-cookie「全部站点」补丁(patches/@steipete__sweet-cookie@0.4.4.patch)', () => {
  function fakeFirefoxProfile(hosts: string[]) {
    const dir = mkdtempSync(join(tmpdir(), 'gugu-ff-'));
    const db = new DatabaseSync(join(dir, 'cookies.sqlite'));
    db.exec(`CREATE TABLE moz_cookies (id INTEGER PRIMARY KEY, originAttributes TEXT NOT NULL DEFAULT '', name TEXT, value TEXT,
      host TEXT, path TEXT, expiry INTEGER, lastAccessed INTEGER, creationTime INTEGER, isSecure INTEGER, isHttpOnly INTEGER,
      inBrowserElement INTEGER DEFAULT 0, sameSite INTEGER DEFAULT 0, rawSameSite INTEGER DEFAULT 0, schemeMap INTEGER DEFAULT 0)`);
    const insert = db.prepare('INSERT INTO moz_cookies (name, value, host, path, expiry, isSecure, isHttpOnly) VALUES (?, ?, ?, ?, ?, 1, 0)');
    db.exec('BEGIN');
    hosts.forEach((host, i) => insert.run(`c${i}`, `v${i}`, host, '/', 4_000_000_000));
    db.exec('COMMIT');
    db.close();
    return dir;
  }

  it('一千五百个站点一次读全(逐站点拼 SQL 会撞上 SQLite 1000 层表达式深度)', async () => {
    const hosts = Array.from({ length: 1500 }, (_, i) => (i % 2 ? `.site${i}.example` : `www.site${i}.example`));
    const dir = fakeFirefoxProfile(hosts);
    try {
      const all = await getCookies({ url: 'https://*', browsers: ['firefox'], firefoxProfile: dir });
      expect(all.cookies).toHaveLength(1500);
      // 对照:按某一个站点读,只回那一个站点的 —— `*` 的「全部」不是库本来就不过滤。
      const one = await getCookies({ url: 'https://www.site0.example', browsers: ['firefox'], firefoxProfile: dir });
      expect(one.cookies.map((c) => c.name)).toEqual(['c0']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/**
 * Measured on sweet-cookie itself: a Chromium store row with a `top_frame_site_key` (a CHIPS cookie) never comes back,
 * only its count in a warning. Linux only: plaintext values need no keyring there; on macOS the read would ask the keychain.
 */
describe.runIf(process.platform === 'linux')('sweet-cookie and partitioned Chromium cookies', () => {
  it('leaves rows with a top_frame_site_key out and counts them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gugu-chromium-'));
    try {
      const db = new DatabaseSync(join(dir, 'Cookies'));
      db.exec(`CREATE TABLE meta (key TEXT, value TEXT); INSERT INTO meta VALUES ('version', '23');
        CREATE TABLE cookies (creation_utc INTEGER, host_key TEXT, top_frame_site_key TEXT NOT NULL DEFAULT '', name TEXT, value TEXT,
        encrypted_value BLOB, path TEXT, expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, samesite INTEGER)`);
      const insert = db.prepare("INSERT INTO cookies VALUES (0, ?, ?, ?, 'v', x'', '/', 0, 1, 0, 0)");
      insert.run('.example.com', '', 'plain');
      insert.run('embed.test', 'https://example.com', 'chip');
      db.close();
      const read = await getCookies({ url: 'https://*', browsers: ['chrome'], chromeProfile: dir });
      expect(read.cookies.map((c) => c.name)).toEqual(['plain']);
      expect(excludedPartitionedCount(read.warnings)).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
