import { isNamedBrowserProfileId } from '@shared/browser';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { app } from 'electron';
import { getCookies } from '@steipete/sweet-cookie';
import { log } from '@main/lib/logger';
import {
  chromiumProfileOption,
  chromiumUserDataRoot,
  classifyCookieReadFailure,
  cookieSourceForBrowserName,
  lastUsedChromiumProfile,
  type CookieReadFailure,
  type CookieSource,
} from './browser-cookie-mapping';

/** System-browser identification for the unavailable import row. */
type DefaultBrowserInfo = { name: string; supported: boolean };

type CookieImportResult =
  | { ok: true; browser: string; imported: number; skipped: number; partial: 'keychain' | 'app-bound' | 'disk-access' | null }
  | { ok: false; browser: string; reason: 'unsupported-browser' | CookieReadFailure; detail?: string };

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

// TODO: Keep import unavailable until standalone Chrome has a reviewed import flow.
// Fail before inspecting any browser data, including calls from a stale settings panel.
export async function importDefaultBrowserCookies(_profileId: string): Promise<CookieImportResult> {
  throw new Error('Login import is unavailable for standalone Chrome');
}

async function _readDefaultBrowser(profileId: string) {
  if (!isNamedBrowserProfileId(profileId)) throw new Error(`not a browser profile you can import into: ${profileId}`);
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
    // macOS 钥匙串会弹系统授权框,人要输密码:给足时间,❌ 默认的几秒就判失败。
    timeoutMs: 120_000,
  });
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
}
