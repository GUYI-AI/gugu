import type { StandaloneHostCommand } from './standalone-browser-pool';

/**
 * @@@cookie-key - whether a standalone Chrome holds the key it encrypts its cookie store with. Without it Chrome still
 * answers `Network.setCookies` and still lists the cookie, but keeps it in memory only: it never reaches disk and is gone at
 * the next start. Chrome says which it is through its own OSCrypt histogram, recorded once when OSCrypt has its key or has
 * given up (after the person answered its keychain dialog). Measured on Chrome for Testing 155.0.8059.12, macOS, one cookie
 * written then Chrome closed:
 *   normal (keychain unlocked)                           Available 1, rows on disk 1
 *   keychain locked, Cancel on Chrome's unlock dialog     Available 0, rows on disk 0
 *   keychain item's access list lacks Chrome, Deny        Available 0, rows on disk 0
 *   Chrome started without a window session (ssh)         Available 0, rows on disk 0
 * The name is Chrome's internal telemetry: a Chrome upgrade that renames it turns "the key is missing" into "cannot tell",
 * never into a silent pass (standalone-cookie-key.test.ts pins the name).
 */
export const COOKIE_KEY_HISTOGRAM = {
  name: 'OSCrypt.EncryptorKeyCount.Available',
  /** The recorded sample is how many encryption keys OSCrypt holds; 0 = none, cookies stay in memory only. */
  available: (sum: number) => sum >= 1,
} as const;

/**
 * How long Chrome may take to decide: its keychain dialog waits for the person, and the histogram only appears once they
 * have answered. The import waits this long, outside the profile's queue (`holdProfileHost`), so tabs keep opening and
 * closing meanwhile.
 */
export const COOKIE_KEY_DECISION_LIMIT_MS = 10 * 60_000;
/**
 * The Electron login migration runs while the profile's first tab opens, inside the profile's queue: that tab and every
 * other tab of the profile wait for it. It waits only this long. Normally Chrome answers within seconds (it reads the
 * keychain item it made itself, without a dialog); when its dialog is up longer, the migration fails this time, leaves no
 * marker and runs again at the next open.
 */
export const COOKIE_KEY_MIGRATION_LIMIT_MS = 15_000;
const POLL_MS = 500;
const COMMAND_TIMEOUT_MS = 15_000;

export class CookieKeyError extends Error {
  constructor(readonly reason: 'unavailable' | 'undetermined', message: string) {
    super(message);
    this.name = 'CookieKeyError';
  }
}

/**
 * Throws unless this Chrome holds its cookie key; waits while Chrome is still deciding, up to `limitMs`. `signal` is the
 * person's Cancel: the wait ends with its abort reason.
 */
export async function requireCookieKey(
  command: StandaloneHostCommand, options: { limitMs: number; pollMs?: number; now?: () => number; signal?: AbortSignal },
): Promise<void> {
  const now = options.now ?? Date.now;
  const deadline = now() + options.limitMs;
  for (;;) {
    options.signal?.throwIfAborted();
    const sum = await recordedSum(command);
    if (sum !== null) {
      if (COOKIE_KEY_HISTOGRAM.available(sum)) return;
      throw new CookieKeyError('unavailable', 'The browser has no key to store logins with (the keychain is locked or refused it)');
    }
    if (now() >= deadline) {
      throw new CookieKeyError('undetermined', `The browser did not say whether it can store logins (${COOKIE_KEY_HISTOGRAM.name} never appeared)`);
    }
    await abortableSleep(options.pollMs ?? POLL_MS, options.signal);
  }
}

/** The histogram's sum, or null while Chrome has not recorded it (CDP answers "Cannot find histogram"). */
async function recordedSum(command: StandaloneHostCommand): Promise<number | null> {
  let reply: { histogram?: { sum?: unknown } };
  try {
    reply = await command('Browser.getHistogram', { name: COOKIE_KEY_HISTOGRAM.name }, AbortSignal.timeout(COMMAND_TIMEOUT_MS)) as typeof reply;
  } catch (error) {
    if (/cannot find histogram/i.test(String(error))) return null;
    throw error;
  }
  const sum = reply.histogram?.sum;
  if (typeof sum !== 'number') throw new Error(`${COOKIE_KEY_HISTOGRAM.name} came back without a sum`);
  return sum;
}

function abortableSleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    // A Cancel during the histogram read has already fired: no abort event is left to wake the sleep.
    if (signal?.aborted) { reject(signal.reason); return; }
    const done = () => { signal?.removeEventListener('abort', stop); resolve(); };
    const timer = setTimeout(done, ms);
    const stop = () => { clearTimeout(timer); reject(signal!.reason); };
    signal?.addEventListener('abort', stop, { once: true });
  });
}
