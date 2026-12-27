import { createHash } from 'node:crypto';
import { atomicWriteText } from '@gugu/core/local/state/paths';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parse as parseTOML } from 'smol-toml';

/**
 * Compatibility with installations that shared a Gugu-owned Codex credential file.
 *
 * 一个 OAuth refresh token 只能有一个主人,❌ 复制它;升级时只复制 API key 登录。
 *
 * 只支持 `cli_auth_credentials_store = "file"`(Codex 的缺省)。凭据在系统钥匙串里时 auth.json 里没有它,
 * 当场报错。
 */

export type CodexAuthSlotPaths = {
  /** Active Codex config root. Migration alone opens the former shared root. */
  nativeRoot: string;
  /** Each connection's own sign-in; `native` holds the one the managed root had itself. */
  vaultRoot(connectionId: string): string;
  /** 记下活动根里那份登录属于哪个连接、哪个账号(不含凭据)。 */
  liveStateFile: string;
};

type LiveState = { connectionId: string; identity: string; boundForLogin?: true };

async function readLiveState(path: string): Promise<LiveState | null> {
  try {
    const value = JSON.parse(await readFile(path, 'utf8')) as Partial<LiveState> | null;
    return value && typeof value.connectionId === 'string' && typeof value.identity === 'string'
      ? { connectionId: value.connectionId, identity: value.identity,
          ...(value.boundForLogin === true ? { boundForLogin: true as const } : {}) }
      : null;
  } catch {
    return null;
  }
}

async function recordLiveState(path: string, state: LiveState): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await atomicWriteText(path, `${JSON.stringify(state)}\n`);
}

const AUTH_FILE = 'auth.json';

/** 账号身份:同一个 ChatGPT 工作区里可以有好几个人,所以「人 + 工作区」一起算。 */
export function codexAuthIdentity(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const doc = raw as { auth_mode?: unknown; OPENAI_API_KEY?: unknown };
  const mode = doc.auth_mode ?? (doc.OPENAI_API_KEY != null ? 'apikey' : 'chatgpt');
  if (mode === 'apikey') {
    const key = doc.OPENAI_API_KEY;
    return typeof key === 'string' && key.trim() ? `apikey:${createHash('sha256').update(key.trim()).digest('hex').slice(0, 16)}` : null;
  }
  if (mode !== 'chatgpt') return null;
  const tokens = (raw as { tokens?: unknown }).tokens;
  if (tokens && typeof tokens === 'object' && !Array.isArray(tokens)) {
    const claims = jwtClaims((tokens as { id_token?: unknown }).id_token);
    const auth = claims?.['https://api.openai.com/auth'];
    const workspace =
      (auth && typeof auth === 'object' ? (auth as { chatgpt_account_id?: unknown }).chatgpt_account_id : undefined) ??
      (tokens as { account_id?: unknown }).account_id;
    const subject = claims?.sub;
    if (typeof subject === 'string' && subject) return `chatgpt:${subject}|${typeof workspace === 'string' ? workspace : ''}`;
  }
  return null;
}

function jwtClaims(token: unknown): Record<string, unknown> | null {
  if (typeof token !== 'string') return null;
  const part = token.split('.')[1];
  if (!part) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function readAuth(root: string): Promise<{ text: string; identity: string | null } | null> {
  let text: string;
  try {
    text = await readFile(join(root, AUTH_FILE), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  try {
    return { text, identity: codexAuthIdentity(JSON.parse(text)) };
  } catch {
    return { text, identity: null };
  }
}

/** 先写临时文件再改名:写到一半崩了也 ❌ 留下半个文件。 */
async function writeAuth(root: string, text: string): Promise<void> {
  await mkdir(root, { recursive: true, mode: 0o700 });
  await atomicWriteText(join(root, AUTH_FILE), text);
}

/** Codex keeps the sign-in in a store other than auth.json (`cli_auth_credentials_store`); Gugu reads only the file. */
export class CodexCredentialStoreError extends Error {
  constructor(readonly store: string) {
    super(
      `Codex keeps its sign-in in "${store}" storage (cli_auth_credentials_store); ` +
        'switching Codex subscriptions requires the default "file" storage'
    );
  }
}

/** 活动根的凭据不在 auth.json 里时,读写这个文件都没有意义。 */
export async function assertCodexFileCredentialStore(nativeRoot: string): Promise<void> {
  let raw: string;
  try {
    raw = await readFile(join(nativeRoot, 'config.toml'), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  let store: unknown;
  try {
    store = parseTOML(raw).cli_auth_credentials_store;
  } catch {
    throw new Error(`Cannot read ${join(nativeRoot, 'config.toml')}; Codex subscriptions were not switched`);
  }
  if (store !== undefined && store !== 'file') throw new CodexCredentialStoreError(String(store));
}

/** Older installations may still have the freshest sign-in in the former shared root.
 * Its owner is a property of the files, independent of the current database selection.
 */
export async function codexAccountUsesLegacyRoot(
  paths: CodexAuthSlotPaths,
  connectionIds: () => Promise<readonly string[]>,
  connectionId: string
): Promise<boolean> {
  const recorded = await readLiveState(paths.liveStateFile);
  if (recorded && recorded.connectionId !== connectionId) return false;
  if (recorded?.boundForLogin) return true;
  const live = await readAuth(paths.nativeRoot);
  if (recorded) return Boolean(live?.identity && live.identity === recorded.identity);
  if (!live?.identity) return connectionId === 'native' && !live && !(await readAuth(paths.vaultRoot('native')));
  const native = await readAuth(paths.vaultRoot('native'));
  if (native?.identity === live.identity) return connectionId === 'native';
  const matches: string[] = [];
  for (const id of await connectionIds()) {
    if (id !== 'native' && (await readAuth(paths.vaultRoot(id)))?.identity === live.identity) matches.push(id);
  }
  if (matches.length === 1) return matches[0] === connectionId;
  return connectionId === 'native' && !native && matches.length === 0;
}

/** Explicit login may replace the identity in a root already assigned to this connection. */
export async function bindLegacyCodexRootForLogin(paths: CodexAuthSlotPaths, connectionId: string): Promise<void> {
  const recorded = await readLiveState(paths.liveStateFile);
  if (recorded?.connectionId === connectionId && recorded.boundForLogin) return;
  const live = await readAuth(paths.nativeRoot);
  if (!live?.identity) throw new Error('The previous Codex sign-in changed; reopen the sign-in dialog');
  await recordLiveState(paths.liveStateFile, { connectionId, identity: live.identity, boundForLogin: true });
}

export async function clearCodexLegacyAccountBinding(paths: CodexAuthSlotPaths, connectionId: string): Promise<void> {
  if ((await readLiveState(paths.liveStateFile))?.connectionId === connectionId) {
    await rm(paths.liveStateFile, { force: true });
  }
}

/** Copy API-key sign-ins only. An OAuth refresh token must have one owner. */
export async function copyCodexUpgradeSignIn(
  previous: CodexAuthSlotPaths, managed: CodexAuthSlotPaths, connectionId: string, vaultIdentity?: string,
): Promise<'api-key' | false | undefined> {
  await assertCodexFileCredentialStore(previous.nativeRoot);
  await assertCodexFileCredentialStore(managed.nativeRoot);
  const state = await readLiveState(previous.liveStateFile);
  const live = await readAuth(previous.nativeRoot);
  if (!live && connectionId === 'native') return undefined;
  if (!live?.identity) return false;
  if (vaultIdentity ? live.identity !== vaultIdentity
    : connectionId !== 'native' && (state?.connectionId !== connectionId || state.identity !== live.identity)) return false;
  if (live.identity.startsWith('chatgpt:')) return false;
  const target = await readAuth(managed.nativeRoot);
  if (target && target.identity !== live.identity) return false;
  const parsed = JSON.parse(live.text) as { tokens?: unknown; OPENAI_API_KEY: string };
  // An inactive OAuth field in a mixed API-key document must not duplicate its refresh token.
  if (!target) await writeAuth(managed.nativeRoot, parsed.tokens ? JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: parsed.OPENAI_API_KEY }) : live.text);
  else {
    const existing = JSON.parse(target.text) as { tokens?: unknown; OPENAI_API_KEY: string };
    if (existing.tokens) await writeAuth(managed.nativeRoot, JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: existing.OPENAI_API_KEY }));
  }
  await recordLiveState(managed.liveStateFile, { connectionId, identity: live.identity });
  return 'api-key';
}

/** 保管目录也要是一份能独立跑 `codex login` / `login status` 的根:凭据只落文件,❌ 落进钥匙串。 */
export async function ensureCodexVault(root: string): Promise<void> {
  await mkdir(root, { recursive: true, mode: 0o700 });
  await writeFile(join(root, 'config.toml'), 'cli_auth_credentials_store = "file"\n', { mode: 0o600, flag: 'wx' }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    }
  );
}
