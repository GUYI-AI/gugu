import { createNativeCredentialAuthority } from '@gugu/core/local/native-credential-authority.mjs';
import { spawn } from '@gugu/core/local/childProcess';
import { homedir } from 'node:os';
import { createClaudeCredentialStore, type ClaudeCredentialLocation, type ClaudeCredentialStore } from './claude-credential-store';
import { nativeConfigRoot } from './native-config-root';

/**
 * Reference, never copy: when the person chose to bring their Claude sign-in into Gugu, Gugu runs Claude in its
 * own configuration root with `CLAUDE_CODE_OAUTH_TOKEN` set to the access token that is current in the person's
 * own root. The sign-in stays theirs and keeps its form; nothing is written into Gugu's root.
 *
 * Renewal is the CLI's own: inside the window where Claude Code renews a token by itself (its last 5 minutes), Gugu
 * has the official CLI look up an MCP server that does not exist in the person's root. That loads the sign-in (and
 * renews it under the CLI's own refresh lock) without a model request, without starting any of the person's MCP
 * servers and without writing to their history (measured on claude 2.1.293: `auth status`, `agents` and `plugin list`
 * do not renew; `mcp list` does but starts every server). Gugu holds no lock around it (the CLI would wait on it and fail) and never reads
 * the refresh token. Its forced entry (`claude auth login` with a refresh token) mints a year-long token and so would
 * change the person's sign-in; it is deliberately not used.
 */

/** A token with less life left than this is not given to a new turn without first trying to renew it. */
export const CLAUDE_TURN_BUDGET_MS = 30 * 60_000;
/** Claude Code renews a sign-in only when this little life is left (measured on claude 2.1.293). */
export const CLAUDE_CLI_RENEW_WINDOW_MS = 5 * 60_000;
const RENEW_TIMEOUT_MS = 90_000;

type ClaudeOAuth = { accessToken: string; expiresAt?: number };
export type ClaudeNativeAccess = ClaudeOAuth;

/** Only the access token and its expiry are read; the refresh token is never touched. */
function parseOAuth(text: string | null): ClaudeOAuth | null {
  if (text === null) return null;
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error('Claude native sign-in is unreadable'); }
  const oauth = (value as { claudeAiOauth?: Record<string, unknown> } | null)?.claudeAiOauth;
  if (!oauth || typeof oauth.accessToken !== 'string' || !oauth.accessToken) return null;
  return {
    accessToken: oauth.accessToken,
    ...(typeof oauth.expiresAt === 'number' && Number.isFinite(oauth.expiresAt) ? { expiresAt: oauth.expiresAt } : {}),
  };
}

/** The person's own root and how the CLI names its keychain item there. */
export function nativeClaudeLocation(env: Record<string, string | undefined>): ClaudeCredentialLocation {
  const root = nativeConfigRoot('claude', env);
  return { root, suffixed: Boolean(env.CLAUDE_CONFIG_DIR?.trim()) };
}

export type ClaudeRenew = (env: Record<string, string>) => Promise<void>;
/** No such server exists; the lookup fails by design after the sign-in has been loaded. */
const RENEW_ARGS = ['mcp', 'get', 'gugu-sign-in-renewal-no-such-server'];

/** The official CLI loads (and so renews) its sign-in; its output and exit code carry nothing Gugu needs. */
function runClaudeRenew(cli: string): ClaudeRenew {
  return (env) => new Promise((resolve, reject) => {
    const child = spawn(cli, RENEW_ARGS, { env, stdio: 'ignore', windowsHide: true });
    const timer = setTimeout(() => child.kill('SIGKILL'), RENEW_TIMEOUT_MS);
    child.once('error', () => { clearTimeout(timer); reject(new Error('Claude CLI could not start')); });
    child.once('exit', () => { clearTimeout(timer); resolve(); });
  });
}

/** Only what the CLI needs to find the person's root and reach the network: no Gugu environment, no credential. */
function renewEnvironment(location: ClaudeCredentialLocation): Record<string, string> {
  const env: Record<string, string> = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: homedir(), DISABLE_AUTOUPDATER: '1' };
  for (const name of ['USER', 'LOGNAME', 'TMPDIR', 'LANG', 'SystemRoot', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE',
    'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'NODE_EXTRA_CA_CERTS']) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  if (location.suffixed) env.CLAUDE_CONFIG_DIR = location.root;
  return env;
}

export function createClaudeNativeAuthority(options: {
  location: ClaudeCredentialLocation;
  renew: ClaudeRenew;
  store?: ClaudeCredentialStore;
  now?: () => number;
}) {
  const store = options.store ?? createClaudeCredentialStore();
  const now = options.now ?? Date.now;
  const read = async () => parseOAuth(await store.read(options.location));
  return createNativeCredentialAuthority<ClaudeOAuth, ClaudeNativeAccess>({
    read, now,
    project: (oauth) => oauth,
    needsRefresh: (oauth, at) => oauth.expiresAt !== undefined && oauth.expiresAt <= at + CLAUDE_TURN_BUDGET_MS,
    serialize: (work) => work(),
    refresh: async () => {
      const current = await read();
      // Outside the CLI's own window it would not renew: keep using the token, which is still valid.
      if (!current || current.expiresAt === undefined || current.expiresAt > now() + CLAUDE_CLI_RENEW_WINDOW_MS) return 'skipped';
      // The child's own failure text is never surfaced: only Gugu's fixed words leave this block. Whether it renewed
      // is read back from the person's root by the authority, not taken from the CLI.
      try { await options.renew(renewEnvironment(options.location)); }
      catch { throw new Error('Claude CLI could not start to renew its native sign-in'); }
    },
    unusable: () => new Error('Claude did not renew its native sign-in; run claude to sign in again'),
  });
}

const authorities = new Map<string, ReturnType<typeof createClaudeNativeAuthority>>();

/** The access token for a Gugu-run Claude that references the person's sign-in, renewed when the CLI allows. */
export async function nativeClaudeAccess(env: Record<string, string | undefined>): Promise<ClaudeNativeAccess | null> {
  const location = nativeClaudeLocation(env);
  const key = `${location.root}\0${location.suffixed}`;
  let authority = authorities.get(key);
  if (!authority) {
    const { resolveLocalAgentCli } = await import('@main/core/acp/transport/local-agent-cli');
    authority = createClaudeNativeAuthority({ location, renew: async (renewEnv) => runClaudeRenew(await resolveLocalAgentCli('claude', 'primary'))(renewEnv) });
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
