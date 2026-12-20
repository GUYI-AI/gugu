import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { app } from 'electron';
import { getCookies } from '@steipete/sweet-cookie';
import { log } from '@main/lib/logger';
import { browserProfilePartition, isNamedBrowserProfileId } from '@shared/browser';
import { browserPool } from './browser-page-views';
import { keychainReads } from './browser-keychain-reader';
import {
  chromiumProfileOption,
  chromiumUserDataRoot,
  classifyCookieReadFailure,
  cookieSourceForBrowserName,
  excludedPartitionedCount,
  lastUsedChromiumProfile,
  partialReadFailure,
  toCdpCookie,
  type CdpCookieParam,
  type CookieReadFailure,
  type CookieSource,
} from './browser-cookie-mapping';
import { COOKIE_KEY_DECISION_LIMIT_MS, CookieKeyError } from './standalone-cookie-key';
import { writeProfileCookies } from './standalone-cookie-write';

/**
 * #7191「从默认浏览器导入登录」—— 一键全量(owner 2026-10-15「懒人式,一次性导入」,❌ 列站点让人勾)。
 *
 * 默认浏览器自动认;它里面全部 cookie 一次导进指定的浏览器配置;只报导了多少、跳过多少。导别人的账号 = 切到另一份
 * 配置再导一次。一次性快照,❌ 同步;只导 cookie,❌ 密码。
 *
 * 读 cookie 全交给 `@steipete/sweet-cookie`(解密、Windows DPAPI、先拷贝快照再读);macOS 钥匙串里那把「Safe Storage」由咕咕的
 * 原生助手在进程内读(browser-keychain-reader.ts,补丁加的 `macKeychainPassword`):系统以咕咕的名义问(连着两次,见那里)。它只按站点读,
 * 一个真实配置有上千个站点,逐个拼进一条 SQL 会超出 SQLite 的表达式深度(1000,实测)⇒ 打了一个补丁:
 * 来源写 `https://*` 就读全部(patches/@steipete__sweet-cookie@0.4.4.patch),整个配置只读一次、钥匙串只读一次。
 *
 * 写进独立 Chrome 的那份配置:经它自己的连接 `Network.setCookies`(没在跑就为这一次拉起),由 Chrome 自己加密落盘,
 * ❌ 碰它的 cookie 库和钥匙串。同名同域同路径的照样覆盖(和在原浏览器里登录一次一样)。
 */

type DefaultBrowserInfo = { name: string; supported: boolean };

type CookieImportResult =
  | { ok: true; browser: string; imported: number; skipped: number; partial: 'keychain' | 'app-bound' | 'disk-access' | null }
  | { ok: false; browser: string; reason: 'unsupported-browser' | 'cookie-key' | 'cookie-key-undetermined' | 'keychain-timeout' | 'cancelled' | CookieReadFailure; detail?: string };

function userDataRoot(source: CookieSource): string | null {
  return chromiumUserDataRoot(source, process.platform, { home: homedir(), localAppData: process.env.LOCALAPPDATA });
}

/** 认不出默认浏览器(没设、或者是咕咕自己)时名字为空。 */
export function defaultBrowser(): DefaultBrowserInfo {
  const name = app.getApplicationNameForProtocol('https://').trim();
  const source = name ? cookieSourceForBrowserName(name) : null;
  return { name, supported: source !== null && chromiumProfileOption(source, process.platform, userDataRoot(source), null) !== null };
}

/** Chromium 系:读哪个配置(见 `chromiumProfileOption`);null = 这台电脑上读不了。 */
async function chromiumProfileFor(source: CookieSource): Promise<{ chromeProfile?: string; edgeProfile?: string } | null> {
  if (source.backend !== 'chrome' && source.backend !== 'edge') return {};
  const root = userDataRoot(source);
  const sep = process.platform === 'win32' ? '\\' : '/';
  const localState = root ? await readFile(`${root}${sep}Local State`, 'utf8').catch(() => null) : null;
  return chromiumProfileOption(source, process.platform, root, localState ? lastUsedChromiumProfile(localState) : null);
}

/** The import running now, if any: one at a time on this computer. */
let running: { cancel: AbortController; keychain: ReturnType<typeof keychainReads> } | null = null;

/** Polled by the settings while an import runs: true while macOS's keychain dialogs wait for the person. */
export function cookieImportStatus(): { waitingForKeychain: boolean } {
  return { waitingForKeychain: running?.keychain.waiting ?? false };
}

/**
 * The person's Cancel: ends a keychain read still waiting at the dialogs, or the wait for the standalone Chrome to say
 * whether it holds its cookie key (its own keychain dialog); the import then reports `cancelled`, having written nothing.
 */
export function cancelCookieImport(): void {
  running?.cancel.abort();
}

export async function importDefaultBrowserCookies(profileId: string): Promise<CookieImportResult> {
  if (!isNamedBrowserProfileId(profileId)) throw new Error(`not a browser profile you can import into: ${profileId}`);
  if (running) throw new Error('A login import is already running');
  const cancel = new AbortController();
  running = { cancel, keychain: keychainReads(cancel.signal) };
  try {
    return await importWith(profileId, running.keychain, cancel.signal);
  } finally {
    running = null;
  }
}

async function importWith(profileId: string, keychain: ReturnType<typeof keychainReads>, cancel: AbortSignal): Promise<CookieImportResult> {
  const { name } = defaultBrowser();
  const source = name ? cookieSourceForBrowserName(name) : null;
  if (!source) return { ok: false, browser: name, reason: 'unsupported-browser' };

  const profile = await chromiumProfileFor(source);
  if (!profile) return { ok: false, browser: name, reason: 'unsupported-browser' };
  const { cookies, warnings } = await getCookies({
    url: 'https://*',
    browsers: [source.backend],
    ...(source.backend === 'chrome' ? { chromiumBrowser: source.chromium } : {}),
    ...profile,
    // macOS: the read waits for the person at the keychain dialogs, up to its own limit (browser-keychain-reader.ts).
    macKeychainPassword: keychain.read,
    // sweet-cookie uses this only for Windows DPAPI now; it keeps the 120 s it had.
    timeoutMs: 120_000,
  });
  if (keychain.ended === 'cancelled') return { ok: false, browser: name, reason: 'cancelled' };
  if (keychain.ended === 'timeout') return { ok: false, browser: name, reason: 'keychain-timeout' };
  log.info('Cookie import: read the default browser', {
    browser: name,
    profile: profile.chromeProfile ?? profile.edgeProfile ?? null,
    read: cookies.length,
    // 只记诊断,❌ 记任何 cookie 的值(sweet-cookie 的 warnings 本身不含值)。
    warnings,
  });
  if (cookies.length === 0) {
    return { ok: false, browser: name, reason: classifyCookieReadFailure(warnings), detail: warnings[0] };
  }

  const mapped = cookies.map(toCdpCookie).filter((cookie): cookie is CdpCookieParam => cookie !== null);
  const partition = browserProfilePartition(profileId);
  let written;
  try {
    // Held outside the profile's queue: the key check may wait minutes for the person at Chrome's keychain dialog.
    written = await writeProfileCookies(operation => browserPool().holdProfileHost(partition, operation), mapped,
      { keepExisting: false, keyLimitMs: COOKIE_KEY_DECISION_LIMIT_MS, signal: cancel });
  } catch (error) {
    if (cancel.aborted) return { ok: false, browser: name, reason: 'cancelled' };
    // The standalone Chrome could not keep what it would be given (standalone-cookie-key.ts): nothing was written.
    if (!(error instanceof CookieKeyError)) throw error;
    log.warn('Cookie import: the standalone browser has no cookie key', { browser: name, profileId, reason: error.reason });
    return { ok: false, browser: name, reason: error.reason === 'unavailable' ? 'cookie-key' : 'cookie-key-undetermined' };
  }
  const imported = written.written;
  // Partitioned cookies sweet-cookie left out count as skipped too, like the ones the mapping leaves out.
  const skipped = excludedPartitionedCount(warnings) + cookies.length - mapped.length + written.skipped;
  const partial = partialReadFailure(warnings);
  log.info('Cookie import: done', { browser: name, profileId, imported, skipped, partial });
  return { ok: true, browser: name, imported, skipped, partial };
}
