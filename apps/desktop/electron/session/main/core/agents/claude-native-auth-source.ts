import { createNativeCredentialAuthority } from '@gugu/core/local/native-credential-authority.mjs';
import { spawn } from '@gugu/core/local/childProcess';
import { homedir } from 'node:os';
import { lockClaudeRefresh } from './claude-auth-slot';
import { createClaudeCredentialStore, type ClaudeCredentialLocation, type ClaudeCredentialStore } from './claude-credential-store';
import { nativeConfigRoot } from './native-config-root';

/**
 * Reference, never copy: when the person chose to bring their Claude sign-in into Gugu, Gugu runs Claude in its
 * own configuration root with `CLAUDE_CODE_OAUTH_TOKEN` set to the access token that is current in the person's
 * own root. The sign-in stays theirs; nothing is written into Gugu's root.
 *
 * Renewal happens in the person's root, by the official CLI, under the CLI's own refresh lock. Claude Code's only
 * forced-refresh entry is `claude auth login` with `CLAUDE_CODE_OAUTH_REFRESH_TOKEN` (+ `CLAUDE_CODE_OAUTH_SCOPES`);
 * it exchanges the refresh token and saves the result into the root it runs in. So, unlike Codex (whose app-server
 * accepts injected tokens and never needs the refresh token here), Gugu reads the person's refresh token for that one
 * child process. It appears only in that child's minimal environment: never in argv, logs, errors, disk or IPC.
 */

/** A token with less life left than this is renewed before a turn starts, so a turn never runs out mid-way. */
export const CLAUDE_TURN_BUDGET_MS = 30 * 60_000;
const LOGIN_TIMEOUT_MS = 60_000;

type ClaudeOAuth = { accessToken: string; refreshToken: string | null; expiresAt?: number; scopes: string[] };
export type ClaudeNativeAccess = { accessToken: string; expiresAt?: number };

function parseOAuth(text: string | null): ClaudeOAuth | null {
  if (text === null) return null;
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error('Claude native sign-in is unreadable'); }
  const oauth = (value as { claudeAiOauth?: Record<string, unknown> } | null)?.claudeAiOauth;
  if (!oauth || typeof oauth.accessToken !== 'string' || !oauth.accessToken) return null;
  return {
    accessToken: oauth.accessToken,
    refreshToken: typeof oauth.refreshToken === 'string' && oauth.refreshToken ? oauth.refreshToken : null,
    ...(typeof oauth.expiresAt === 'number' && Number.isFinite(oauth.expiresAt) ? { expiresAt: oauth.expiresAt } : {}),
    scopes: Array.isArray(oauth.scopes) ? oauth.scopes.filter((scope): scope is string => typeof scope === 'string') : [],
  };
}

/** The person's own root and how the CLI names its keychain item there. */
export function nativeClaudeLocation(env: Record<string, string | undefined>): ClaudeCredentialLocation {
  const root = nativeConfigRoot('claude', env);
  return { root, suffixed: Boolean(env.CLAUDE_CONFIG_DIR?.trim()) };
}

export type ClaudeLogin = (env: Record<string, string>) => Promise<number | null>;

/** The official CLI, with nothing but what a login needs. Its output is discarded: it could echo account details. */
function runClaudeLogin(cli: string): ClaudeLogin {
  return (env) => new Promise((resolve, reject) => {
    const child = spawn(cli, ['auth', 'login'], { env, stdio: 'ignore', windowsHide: true });
    const timer = setTimeout(() => child.kill('SIGKILL'), LOGIN_TIMEOUT_MS);
    child.once('error', (error: NodeJS.ErrnoException) => { clearTimeout(timer); reject(new Error(`Claude CLI could not start (${error.code ?? 'error'})`)); });
    child.once('exit', (code) => { clearTimeout(timer); resolve(code); });
  });
}

/** Only what a login needs: no Gugu environment, no other credential. */
function loginEnvironment(location: ClaudeCredentialLocation, oauth: ClaudeOAuth): Record<string, string> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: homedir(),
    CLAUDE_CODE_OAUTH_REFRESH_TOKEN: oauth.refreshToken!,
    CLAUDE_CODE_OAUTH_SCOPES: oauth.scopes.join(' '),
  };
  for (const name of ['USER', 'LOGNAME', 'TMPDIR', 'LANG', 'SystemRoot', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE']) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  if (location.suffixed) env.CLAUDE_CONFIG_DIR = location.root;
  return env;
}

export function createClaudeNativeAuthority(options: {
  location: ClaudeCredentialLocation;
  login: ClaudeLogin;
  store?: ClaudeCredentialStore;
  now?: () => number;
}) {
  const store = options.store ?? createClaudeCredentialStore();
  const now = options.now ?? Date.now;
  const read = async () => parseOAuth(await store.read(options.location));
  return createNativeCredentialAuthority<ClaudeOAuth, ClaudeNativeAccess>({
    read, now,
    project: (oauth) => ({ accessToken: oauth.accessToken, ...(oauth.expiresAt !== undefined ? { expiresAt: oauth.expiresAt } : {}) }),
    needsRefresh: (oauth, at) => oauth.expiresAt !== undefined && oauth.expiresAt <= at + CLAUDE_TURN_BUDGET_MS,
    serialize: (work) => work(),
    refresh: async () => {
      let release: () => Promise<void>;
      try { release = await lockClaudeRefresh(options.location.root, 0); }
      catch (error) {
        if ((error as { code?: unknown }).code === 'ELOCKED') return 'skipped';
        throw new Error('Claude native refresh lock is unavailable');
      }
      try {
        const current = await read();
        if (!current?.refreshToken || !current.scopes.length) throw new Error('Claude native sign-in cannot be renewed here; run claude to sign in again');
        // Re-read under the lock: the person's CLI may have renewed it while we waited.
        if (current.expiresAt === undefined || current.expiresAt > now() + CLAUDE_TURN_BUDGET_MS) return;
        let env: Record<string, string> | null = loginEnvironment(options.location, current);
        let code: number | null = null;
        let started = true;
        // The child's own failure text is never surfaced: only Gugu's fixed words and an exit code leave this block.
        try { code = await options.login(env); } catch { started = false; }
        finally { env = null; }
        if (!started) throw new Error('Claude CLI could not start to renew its native sign-in');
        if (code !== 0) throw new Error(`Claude could not renew its native sign-in (exit ${code ?? 'signal'}); run claude to sign in again`);
      } finally {
        await release();
      }
    },
    unusable: () => new Error('Claude did not save a renewed native sign-in; run claude to sign in again'),
  });
}

const authorities = new Map<string, ReturnType<typeof createClaudeNativeAuthority>>();

/** The access token for a Gugu-run Claude that references the person's sign-in, renewed when a turn needs it. */
export async function nativeClaudeAccess(env: Record<string, string | undefined>): Promise<ClaudeNativeAccess | null> {
  const location = nativeClaudeLocation(env);
  const key = `${location.root}\0${location.suffixed}`;
  let authority = authorities.get(key);
  if (!authority) {
    const { resolveLocalAgentCli } = await import('@main/core/acp/transport/local-agent-cli');
    authority = createClaudeNativeAuthority({ location, login: async (loginEnv) => runClaudeLogin(await resolveLocalAgentCli('claude', 'primary'))(loginEnv) });
    authorities.set(key, authority);
  }
  return authority({ useToken: true });
}

export const CLAUDE_NATIVE_TOKEN_ENV = 'CLAUDE_CODE_OAUTH_TOKEN';

type IssuedListener = (sessionId: string, expiresAt: number | undefined) => void;
let issued: IssuedListener | null = null;
/** The session host learns which token each Claude session process started with (to move it on between turns). */
export function onClaudeSessionTokenIssued(listener: IssuedListener | null): void { issued = listener; }
export function claudeSessionTokenIssued(sessionId: string, expiresAt: number | undefined): void { issued?.(sessionId, expiresAt); }
