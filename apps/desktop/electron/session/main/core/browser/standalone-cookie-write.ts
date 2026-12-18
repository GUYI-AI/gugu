import type { CdpCookieParam } from './browser-cookie-mapping';
import type { ProfileHost } from './standalone-browser-pool';

export type CookieWriteResult = { written: number; skipped: number; kept: number };

const COMMAND_TIMEOUT_MS = 15_000;

/**
 * Write cookies into one standalone Chrome profile over its page connection. Chrome stores and encrypts them itself, so
 * nothing here touches its cookie database or the system keychain. A cookie Chrome rejects counts as skipped; a command
 * that times out stops the whole write (the connection is gone, every later cookie would wait out the same timeout).
 * `keepExisting`: a cookie the profile already has (same name, domain and path) stays as Chrome has it.
 */
export async function writeProfileCookies(
  withHost: ProfileHost, cookies: readonly CdpCookieParam[], options: { keepExisting: boolean },
): Promise<CookieWriteResult> {
  const result = { written: 0, skipped: 0, kept: 0 };
  if (!cookies.length) return result;
  await withHost(async command => {
    let present = new Set<string>();
    if (options.keepExisting) {
      const urls = [...new Set(cookies.map(cookie => cookie.url))];
      const reply = await command('Network.getCookies', { urls }, AbortSignal.timeout(COMMAND_TIMEOUT_MS)) as
        { cookies: Array<{ name: string; domain: string; path: string }> };
      present = new Set(reply.cookies.map(cookie => cookieKey(cookie.name, cookie.domain, cookie.path)));
    }
    for (const cookie of cookies) {
      if (present.has(cookieKey(cookie.name, cookie.domain ? `.${cookie.domain}` : new URL(cookie.url).hostname, cookie.path))) {
        result.kept++;
        continue;
      }
      const signal = AbortSignal.timeout(COMMAND_TIMEOUT_MS);
      try {
        await command('Network.setCookies', { cookies: [cookie] }, signal);
        result.written++;
      } catch (error) {
        if (signal.aborted) throw error;
        result.skipped++;
      }
    }
  });
  return result;
}

function cookieKey(name: string, domain: string, path: string): string {
  return `${name}\n${domain}\n${path}`;
}
