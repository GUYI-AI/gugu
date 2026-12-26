import { atomicWriteText } from '@gugu/core/local/state/paths';
import { mkdir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { log } from '@main/lib/logger';
import lockfile from '../../lib/proper-lockfile';
import type { ClaudeCredentialLocation, ClaudeCredentialStore } from './claude-credential-store';

/**
 * Claude sessions and account switching share one Gugu-owned config root.
 *
 * 每个 OAuth 账号同一时刻只有**一份**权威凭据:正在用的那个在活动根里(CLI 会原地刷新、轮换 refresh token),
 * 其余的在各自的保管目录 `<连接 home>/.claude`(凭据放那个根对应的钥匙串条目或 `.credentials.json`)。
 * 换出时先把活动根里那份(已轮换过的)写回它的主人,再换入新的 —— 否则主人手里那份 refresh token 已经作废,
 * 下次换回来就得重新登录。写回前比 `expiresAt`:活动根里那份比保管目录里的还旧,说明保管目录那份是后来被刷新过的,
 * 这时写回等于拿作废的 token 盖掉有效的。
 *
 * 凭据文本里属于账号的只有 `claudeAiOauth` 这一个键,同一份文本里还可能放别的东西(例如 MCP 服务器的登录)。
 * 换账号只换这一个键,其余原样留在活动根里,❌ 整段文本互换。
 * `.claude.json` 同理,只动属于账号的两格(`oauthAccount`、`hasCompletedOnboarding`)。
 *
 * 「活动根里此刻是谁」:活动根旁边一条记录,写着哪个咕咕账号的哪个连接、哪个 Claude 账号。活动根整台电脑一份,连接
 * 各归各的咕咕账号,所以记录里必须有咕咕账号。下次先认这条记录,再用 `.claude.json` 的 `oauthAccount.accountUuid`
 * 校验(选中的可能是 API 连接,拿「选中的」判不了)。记录对不上(用户在终端里自己 `claude login` 过)才按身份在
 * 记录那个咕咕账号的连接里找,找不到就当未知账号,换出前另存副本。
 *
 * 换咕咕账号:新账号的进程在用到 Claude 之前先认领活动根(claimClaudeSlot),把上一个账号的登录存回它自己的目录,
 * 换进这个账号选中的;它没有登录就是没登录,❌ 接着用上一个账号的。
 *
 * 和 CLI 拿同样的锁(bundled CLI 源码里看到的,claude-agent-sdk 0.3.293;对真 CLI 实测过它会等):
 * - 换凭据期间拿着活动根与目标保管目录的刷新锁:CLI 要刷新 token 时会一直等到我们放锁,
 *   不会在中途把旧账号刷新出来的新 token 写回来、盖掉换进去的账号。
 * - 改凭据时拿着那个根的 `.storage-write` 锁:CLI 改凭据(存 MCP 登录、存新 token)都在这把锁里「重读 → 改 → 写」。
 * - 改 `.claude.json` 时拿着它的锁:CLI 写这个文件时会等一会儿(约 1.5 秒),等不到就重读文件、在最新内容上改它那一处。
 *   我们只在「读 → 改 → 写」那几毫秒里拿着,它总能等到。
 * 在终端里开着的 `claude` 也守这些锁。
 */

export type ClaudeAuthSlotPaths = {
  /** Active Claude config root. Migration alone opens the former shared root. */
  nativeRoot: string;
  /** 活动根的 `.claude.json`:没导出 `CLAUDE_CONFIG_DIR` 时在 home 下,导出了就在那个根里。 */
  nativeGlobalConfig: string;
  /** 用户导出了 `CLAUDE_CONFIG_DIR` ⇒ 活动根的钥匙串条目带哈希后缀。 */
  nativeSuffixed: boolean;
  /** Inactive sign-ins, including the managed root's own native sign-in. */
  vaultRoot(connectionId: string): string;
  /** 活动根里出现了谁都不认识的账号时,换出前留一份副本在这里。 */
  backupDir: string;
  /** 记下上一次换进活动根的是谁(不含凭据)。 */
  liveStateFile: string;
  /** 这个进程的咕咕账号。 */
  account: string;
  /** 这台电脑上每个咕咕账号存 Claude 登录的目录(`<目录>/<连接>/.claude`)。迁移旧目录时没有。 */
  homes?: ClaudeSignInHomes;
  store: ClaudeCredentialStore;
  /** 锁被 CLI 拿着时重试几次(缺省约等十几秒);测试传 0。 */
  lockRetries?: number;
};

type ClaudeSignInHome = { account: string; root: string };
type ClaudeSignInHomes = {
  /** 各账号自己的目录;账号共用一个目录时只有那一个。 */
  list(): Promise<ClaudeSignInHome[]>;
  /** 不在上面的账号(账号共用一个目录的版本里存的)在这里。 */
  shared: string;
  /** 最后往 `shared` 里存的咕咕账号;账号共用一个目录时没有。 */
  sharedOwner?: string | null;
  /** 共用一个目录、而且这台电脑上不止一个账号。 */
  mixed(): Promise<boolean>;
};

const NATIVE = 'native';
/** 原生连接在存放目录里的名字。 */
export const claudeVaultName = (connectionId: string): string => connectionId === NATIVE ? 'managed-native' : connectionId;
const GLOBAL_CONFIG = '.claude.json';
const ACCOUNT_KEYS = ['oauthAccount', 'hasCompletedOnboarding'] as const;

type Account = { identity: string; fields: Record<string, unknown> };
type Json = Record<string, unknown>;

const native = (paths: ClaudeAuthSlotPaths): ClaudeCredentialLocation => ({ root: paths.nativeRoot, suffixed: paths.nativeSuffixed });
export const vaultAt = (root: string): ClaudeCredentialLocation => ({ root, suffixed: true });
const vault = (paths: ClaudeAuthSlotPaths, id: string): ClaudeCredentialLocation => vaultAt(paths.vaultRoot(id));
const configAt = (root: string): string => join(root, GLOBAL_CONFIG);
const vaultConfig = (paths: ClaudeAuthSlotPaths, id: string): string => configAt(paths.vaultRoot(id));

const isObject = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);

async function readJson(path: string): Promise<Json | null> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) ? value : null;
  } catch {
    throw new Error(`Cannot read ${path}; Claude subscriptions were not switched`);
  }
}

/** 账号身份:`oauthAccount.accountUuid`。 */
function claudeAccountIdentity(config: Json | null): string | null {
  const account = config?.oauthAccount;
  const uuid = isObject(account) ? account.accountUuid : null;
  return typeof uuid === 'string' && uuid ? uuid : null;
}

async function readAccount(path: string): Promise<Account | null> {
  const config = await readJson(path);
  const identity = claudeAccountIdentity(config);
  if (!config || !identity) return null;
  const fields: Json = {};
  for (const key of ACCOUNT_KEYS) if (key in config) fields[key] = config[key];
  return { identity, fields };
}

const DEFAULT_LOCK_RETRIES = 30;
const retryOptions = (retries: number) => ({ retries, minTimeout: 100, maxTimeout: 500 });
/** 锁的维护定时器出错时别把主进程带走(proper-lockfile 缺省是直接抛)。换一次凭据不到一秒,用不着它。 */
const ignoreCompromise = () => undefined;

function lockBusy(error: unknown): Error {
  return (error as { code?: unknown })?.code === 'ELOCKED'
    ? new Error('Claude is updating its sign-in right now; try switching again in a moment')
    : error as Error;
}

/**
 * 拿 CLI 也拿的那一把(锁就是 `lockfilePath` 这个目录,两边 mkdir 同一个路径互斥)。
 * proper-lockfile 在进程内按第一个参数记账,所以第一个参数也传锁目录本身:同一个根上的两把锁
 * 若都按根记,后拿的会盖掉先拿的那条账,先拿的那把就再也放不掉,下一次切换被自己留下的锁挡住。
 */
async function lockLikeClaude(lockfilePath: string, retries: number, timing: { stale: number; update: number }): Promise<() => Promise<void>> {
  const release = await lockfile
    .lock(lockfilePath, { realpath: false, lockfilePath, ...timing, retries: retryOptions(retries), onCompromised: ignoreCompromise })
    .catch((error: unknown) => { throw lockBusy(error); });
  return () => release().catch(() => undefined);
}

/**
 * CLI 刷新 token 时拿的两把锁:`<根>/.oauth_refresh.lock`,以及老版本用的 `<根的真实路径>.lock`;
 * 时长与 CLI 一致(stale 60s、update 5s),同一把锁两边的 stale 不一致会互相判成过期。
 */
async function lockRefresh(root: string, retries: number): Promise<() => Promise<void>> {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const timing = { stale: 60_000, update: 5_000 };
  const releaseCurrent = await lockLikeClaude(join(root, '.oauth_refresh.lock'), retries, timing);
  try {
    const releaseLegacy = await lockLikeClaude(`${await realpath(root).catch(() => root)}.lock`, retries, timing);
    return async () => {
      await releaseLegacy();
      await releaseCurrent();
    };
  } catch (error) {
    await releaseCurrent();
    throw error;
  }
}

/** CLI 改凭据时拿的锁:`<根>/.storage-write.lock`(它调的是 `lock(<根>/.storage-write)`,锁目录取缺省的 `.lock` 后缀),stale 15s。 */
async function lockStorage(root: string, retries: number): Promise<() => Promise<void>> {
  await mkdir(root, { recursive: true, mode: 0o700 });
  return lockLikeClaude(join(root, '.storage-write.lock'), retries, { stale: 15_000, update: 7_500 });
}

/** 一个根上 CLI 会拿的全部凭据锁,按 CLI 自己的先后(先刷新、后写凭据)拿。 */
async function lockCredentials(root: string, retries: number): Promise<() => Promise<void>> {
  const releaseRefresh = await lockRefresh(root, retries);
  try {
    const releaseStorage = await lockStorage(root, retries);
    return async () => {
      await releaseStorage();
      await releaseRefresh();
    };
  } catch (error) {
    await releaseRefresh();
    throw error;
  }
}

/** 先写临时文件再改名:写到一半崩了,留下的要么是旧的、要么是新的。路径是符号链接就写到它指向的文件,链接本身留着。 */
async function writeJsonAtomic(path: string, value: Json): Promise<void> {
  const target = await realpath(path).catch(() => path);
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  await atomicWriteText(target, `${JSON.stringify(value, null, 2)}\n`);
}

/** 只改账号那两格,其余原样;在 CLI 同一把锁(`<文件>.lock`)里重读再写。 */
export async function mergeAccount(path: string, fields: Json | null, retries = DEFAULT_LOCK_RETRIES): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const release = await lockLikeClaude(`${path}.lock`, retries, { stale: 10_000, update: 5_000 });
  try {
    const config = (await readJson(path)) ?? {};
    for (const key of ACCOUNT_KEYS) {
      if (fields === null) delete config[key];
      else if (key in fields) config[key] = fields[key];
    }
    await writeJsonAtomic(path, config);
  } finally {
    await release();
  }
}

/**
 * `account`:哪个咕咕账号的连接。`identity` 空 = 换进去时它没有登录,之后在活动根里登的就是它的。
 * `pending`:正在换成它,还没换完(凭据与账号信息是两个文件)。
 * `boundForLogin`:在活动根里登过(或退过)它,之后活动根里登的是谁都是它的。
 */
type LiveState = { account: string; connectionId: string; identity: string; pending?: true; nativeVaultCleanup?: true; boundForLogin?: true };

async function readLiveState(paths: ClaudeAuthSlotPaths, file = paths.liveStateFile): Promise<LiveState | null> {
  try {
    const value: unknown = JSON.parse(await readFile(file, 'utf8'));
    if (!isObject(value) || typeof value.connectionId !== 'string' || typeof value.identity !== 'string') return null;
    return { account: typeof value.account === 'string' ? value.account : paths.account,
      connectionId: value.connectionId, identity: value.identity,
      ...(value.pending === true ? { pending: true } : {}),
      ...(value.boundForLogin === true ? { boundForLogin: true } : {}),
      ...(value.nativeVaultCleanup === true ? { nativeVaultCleanup: true } : {}) };
  } catch {
    return null;
  }
}

async function recordLiveState(paths: ClaudeAuthSlotPaths, state: Omit<LiveState, 'account'> & { account?: string }): Promise<void> {
  await writeJsonAtomic(paths.liveStateFile, { account: paths.account, ...state });
}

/** 一个连接的保管目录,连接可以是别的咕咕账号的。 */
async function vaultRootOf(paths: ClaudeAuthSlotPaths, { account, connectionId }: Pick<LiveState, 'account' | 'connectionId'>): Promise<string> {
  if (!paths.homes || account === paths.account) return paths.vaultRoot(connectionId);
  const home = (await paths.homes.list()).find((entry) => entry.account === account)?.root ?? paths.homes.shared;
  return join(home, claudeVaultName(connectionId), '.claude');
}

/** 一个存放目录里有保管目录的连接。 */
async function connectionsIn(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isDirectory() && existsSync(join(root, entry.name, '.claude')))
    .map((entry) => entry.name).filter((name) => name !== claudeVaultName(NATIVE));
}

/** 要换进来的账号本来就在活动根里:不搬,只把记录对齐到它。 */
async function keepInPlace(paths: ClaudeAuthSlotPaths, targetId: string): Promise<void> {
  const live = await readAccount(paths.nativeGlobalConfig);
  const recorded = await readLiveState(paths);
  if (live || (recorded ? recorded.account !== paths.account : paths.homes)) {
    await recordLiveState(paths, { connectionId: targetId, identity: live?.identity ?? '' });
  }
}

function parseCredential(text: string | null): Json | null {
  if (text === null) return null;
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

/** 一份凭据文本里的账号登录(`claudeAiOauth`),没有或读不出来 = null。 */
export function oauthOf(text: string | null): Json | null {
  const oauth = parseCredential(text)?.claudeAiOauth;
  return isObject(oauth) ? oauth : null;
}

/** 这份凭据里确实没有登录。写了一半或坏掉的读不出来,不算。 */
const holdsNoSignIn = (text: string | null): boolean => text === null || (parseCredential(text) !== null && !oauthOf(text));

/** 在 `base` 的基础上换上 `oauth`,`base` 里别的键原样保留;`base` 读不出来就只放这一个键。 */
export function withOauth(base: string | null, oauth: Json): string {
  return JSON.stringify({ ...(parseCredential(base) ?? {}), claudeAiOauth: oauth });
}

function withoutOauth(text: string): string {
  const credentials = parseCredential(text);
  if (!credentials) throw new Error('Could not read Claude credentials; retry migration');
  if (!('claudeAiOauth' in credentials)) return text;
  delete credentials.claudeAiOauth;
  return JSON.stringify(credentials);
}

/** `live` 严格早于 `saved` 过期 ⇒ 保管目录那份是后来被刷新过的,活动根里这份是作废的旧 token。读不出过期时间就当不旧。 */
export function oauthIsOlder(live: Json, saved: Json | null): boolean {
  const liveExpiry = live.expiresAt;
  const savedExpiry = saved?.expiresAt;
  return typeof liveExpiry === 'number' && typeof savedExpiry === 'number' && liveExpiry < savedExpiry;
}

type Owner = { root: string; connectionId: string };

/**
 * @@@claude-live-decides - 活动根正归它用(记录写着它登在里面,而且换完了):以活动根为准,里面空了就是退出了。
 * 保管目录里那份是上次换出时留下的旧的,只有活动根归别的连接用时才算数。换到一半断了(`pending`)时活动根也可能是空的,
 * 那时保管目录里的是唯一的一份,❌ 当成退出;活动根里的凭据读不出来(写了一半、坏了)也不是退出;换进去时就没登录的(`identity` 空)也一样,之后才存进来的那份要用。
 */
const liveDecides = (recorded: LiveState): boolean => !recorded.pending && (recorded.identity !== '' || !!recorded.boundForLogin);

/** 活动根里还是记录写的那份登录,或者已经退出了;原生的在终端里换了账号也还是原生的;换进去时没登录的,之后登的就是它的。 */
function recordHolds(paths: ClaudeAuthSlotPaths, recorded: LiveState, live: Account | null): boolean {
  if (recorded.identity === (live?.identity ?? '') || liveDecides(recorded) && (!live || recorded.connectionId === NATIVE)) return true;
  return recorded.identity === '' && !!paths.homes;
}

async function signedOutInPlace(paths: ClaudeAuthSlotPaths, owner: Owner, liveText: string | null): Promise<boolean> {
  if (!holdsNoSignIn(liveText)) return false;
  const recorded = await readLiveState(paths);
  return !!recorded && liveDecides(recorded) && await vaultRootOf(paths, recorded) === owner.root;
}

/**
 * 活动根里此刻是哪个连接的账号。`selectedId` = 调用方认为当前选中的连接。
 *
 * 0. 上一次换进去的记录,账号还对得上,或者活动根里已经退出了、归原生用(@@@claude-live-decides) ⇒ 就是它。
 *    ❌ 只靠「选中的」:选中 API 连接之后再选回账号 A,选中的是 API 连接,判不出活动根里是 A,
 *    会把 A 轮换过的 token 存到 native 名下。
 * 1. 没有记录 = 从没换过(换进去之前先写记录,见 swapUnderLock;单一目录之前 Claude 也从不往活动根里换)⇒ native。
 *    ❌ 按身份认:原生登录和某个账号连接常是同一个号登了两次,身份一样、token 是两份,
 *    认成那个连接的话,原生那份会被存到它名下,原生就再也选不回来。
 * 2. 有记录但账号对不上 = 用户在终端里换过登录:选中的账号和它一致 ⇒ 选中的;
 *    `native` 还没有保管的账号 ⇒ native(用户自己在 CLI 里登录的);
 * 3. 否则按身份在所有连接里找;找不到 = 未知账号(null)。
 */
async function claudeLiveOwner(
  paths: ClaudeAuthSlotPaths,
  connectionIds: readonly string[],
  selectedId: string | null
): Promise<Owner | null> {
  const live = await readAccount(paths.nativeGlobalConfig);
  const recorded = await readLiveState(paths);
  const own = !recorded || recorded.account === paths.account;
  const account = own ? paths.account : recorded.account;
  const at = async (connectionId: string): Promise<Owner> => ({ root: await vaultRootOf(paths, { account, connectionId }), connectionId });
  if (!recorded) return at(NATIVE);
  const known = !own || connectionIds.includes(recorded.connectionId);
  if (known && recordHolds(paths, recorded, live)) return at(recorded.connectionId);
  const identityOf = async (id: string) => (await readAccount(configAt((await at(id)).root)))?.identity;
  const selected = own ? selectedId : recorded.connectionId;
  if (selected && selected !== NATIVE && live && await identityOf(selected) === live.identity) return at(selected);
  const nativeSaved = await identityOf(NATIVE);
  if (!nativeSaved) return at(NATIVE);
  if (!live) return null;
  if (nativeSaved === live.identity) return at(NATIVE);
  for (const id of own ? connectionIds : await connectionsIn(dirname(dirname((await at(NATIVE)).root)))) {
    if (id !== NATIVE && await identityOf(id) === live.identity) return at(id);
  }
  return null;
}

/** 读某个连接的登录态该去哪个根:它的账号此刻在活动根里就读活动根(那份才是最新的),否则读它的保管目录。 */
export async function claudeCredentialRoot(
  paths: ClaudeAuthSlotPaths,
  connectionIds: readonly string[],
  connectionId: string,
  selectedId: string | null
): Promise<'native' | 'vault'> {
  return (await claudeLiveOwner(paths, connectionIds, selectedId))?.root === paths.vaultRoot(connectionId) ? 'native' : 'vault';
}

type ActivateOptions = {
  /** 迁移旧目录:活动根必须还是这个账号;原生没有登录就换成没登录。 */
  migration?: { expectedIdentity: string };
  /** 目标没有登录就换成没登录,❌ 报错。 */
  signedOutAllowed?: boolean;
};

/** 把活动根换成 `targetId` 的账号。`connectionIds` = 全部 OAuth 连接(含 `native`),`currentId` = 换之前选中的连接。 */
export async function activateClaudeAccount(
  paths: ClaudeAuthSlotPaths,
  connectionIds: readonly string[],
  targetId: string,
  currentId: string | null,
  options: ActivateOptions = {},
): Promise<void> {
  await finishPendingSwap(paths);
  // 已经在活动根里(含「用户从没登录过,原生连接就是空的」):什么都不用搬,把记录对齐即可。
  if (!options.migration && await inPlace(paths, await claudeLiveOwner(paths, connectionIds, currentId), targetId)) return keepInPlace(paths, targetId);
  await underSwapLocks(paths, paths.vaultRoot(targetId), () => swapUnderLock(paths, connectionIds, targetId, currentId, options));
}

/** 先活动根、再目标保管目录:CLI 一次只拿一个根的锁,固定这个顺序不会和它互等。 */
async function underSwapLocks(paths: ClaudeAuthSlotPaths, targetRoot: string, work: () => Promise<void>): Promise<void> {
  const retries = paths.lockRetries ?? DEFAULT_LOCK_RETRIES;
  const releaseNative = await lockCredentials(paths.nativeRoot, retries);
  try {
    const releaseTarget = await lockCredentials(targetRoot, retries);
    try {
      await work();
    } finally {
      await releaseTarget();
    }
  } finally {
    await releaseNative();
  }
}

/** 活动根属于目标,而且那份是它最新的:保管目录里没有,或不比活动根里的新,或已经在活动根里退出了。 */
async function inPlace(paths: ClaudeAuthSlotPaths, owner: Owner | null, targetId: string): Promise<boolean> {
  if (owner?.root !== paths.vaultRoot(targetId)) return false;
  const saved = oauthOf(await paths.store.read(vault(paths, targetId)));
  const liveText = await paths.store.read(native(paths));
  const live = oauthOf(liveText);
  if (!saved) return true;
  return live ? !oauthIsOlder(live, saved) : signedOutInPlace(paths, owner, liveText);
}

/** 活动根里换上这份登录;`null` = 没登录(别的键原样留着)。 */
async function putLive(paths: ClaudeAuthSlotPaths, liveText: string | null, oauth: Json | null, account: Account | null): Promise<void> {
  if (oauth) await paths.store.write(native(paths), withOauth(liveText, oauth));
  else await paths.store.updateExisting(native(paths), withoutOauth);
  await mergeAccount(paths.nativeGlobalConfig, account?.fields ?? null, paths.lockRetries ?? DEFAULT_LOCK_RETRIES);
}

async function backUp(directory: string, credentials: string, account: Account | null): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  await writeFile(join(directory, `credentials-${stamp}.json`), JSON.stringify({ credentials, account: account?.fields ?? null }), { mode: 0o600 });
}

/**
 * 上一次换到一半就断了(崩溃、断电):接着换完。换出去的那份在记下 `pending` 之前就存好了。先核目标保管目录里还是不是
 * 记下的那个 Claude 账号:不是就不换,活动根留成没登录(原来那份另存副本),等用户重新登录。
 */
async function finishPendingSwap(paths: ClaudeAuthSlotPaths): Promise<void> {
  const interrupted = await readLiveState(paths);
  if (!interrupted?.pending) return;
  const root = await vaultRootOf(paths, interrupted);
  await underSwapLocks(paths, root, async () => {
    const liveText = await paths.store.read(native(paths));
    const oauth = oauthOf(await paths.store.read(vaultAt(root)));
    const account = await readAccount(configAt(root));
    const { pending: _pending, ...state } = interrupted;
    if (state.identity && oauth && account?.identity === state.identity) {
      await putLive(paths, liveText, oauth, account);
      return recordLiveState(paths, state);
    }
    if (state.identity) {
      log.warn('An interrupted Claude sign-in switch could not be finished: its saved sign-in is not the recorded one', { connectionId: state.connectionId });
      await backUpLive(paths, liveText);
    }
    await putLive(paths, liveText, null, null);
    await recordLiveState(paths, { ...state, identity: '' });
  });
}

const backUpLive = async (paths: ClaudeAuthSlotPaths, liveText: string | null): Promise<void> => {
  if (liveText !== null) await backUp(paths.backupDir, liveText, await readAccount(paths.nativeGlobalConfig));
};

/**
 * @@@claude-slot-claim - 这个咕咕账号的进程在用到 Claude 之前认领活动根。活动根已经是它的就不动;是别的账号的,就把那份
 * 存回那个账号的目录,换进 `selectedId`(没有登录就是没登录)。
 */
export async function claimClaudeSlot(paths: ClaudeAuthSlotPaths, connectionIds: readonly string[], selectedId: string): Promise<void> {
  await adoptEarlierRecords(paths, connectionIds);
  await finishPendingSwap(paths);
  if ((await readLiveState(paths))?.account === paths.account) return;
  await activateClaudeAccount(paths, connectionIds, selectedId, null, { signedOutAllowed: true });
}

/** 存放目录里登着这个 Claude 账号的连接。 */
async function connectionOf(home: string, identity: string): Promise<string | null> {
  for (const id of await connectionsIn(home)) {
    if ((await readAccount(configAt(join(home, id, '.claude'))))?.identity === identity) return id;
  }
  return null;
}

/** 认不出归属的原生登录:另存副本,不再用。 */
async function retireNative(paths: ClaudeAuthSlotPaths, home: string, isOthers: (identity: string) => Promise<boolean>): Promise<void> {
  const root = join(home, claudeVaultName(NATIVE), '.claude');
  const saved = await readAccount(configAt(root));
  if (!saved || !await isOthers(saved.identity)) return;
  const text = await paths.store.read(vaultAt(root));
  if (text !== null) await backUp(join(home, 'unrecognized-sign-ins'), text, saved);
  await paths.store.updateExisting(vaultAt(root), withoutOauth);
  await mergeAccount(configAt(root), null, paths.lockRetries ?? DEFAULT_LOCK_RETRIES);
}

/** 升级前最后在用的咕咕账号:窗口启动时、还没人登录之前记下的(desktop-startup-maintenance.ts @@@claude-last-account);不知道 = 空。 */
async function lastAccountBefore(paths: ClaudeAuthSlotPaths): Promise<string> {
  const kept = await readJson(paths.liveStateFile).catch(() => null);
  return typeof kept?.lastAccount === 'string' ? kept.lastAccount : '';
}

type EarlierRecord = { home: ClaudeSignInHome; state: LiveState; rank: number[] };

/** 各存放目录里从前的记录,最像活动根主人的在最前:Claude 账号对得上的先,然后是自己添加的连接,然后是新的。 */
async function earlierRecords(paths: ClaudeAuthSlotPaths, homes: ClaudeSignInHome[], accountOf: (home: ClaudeSignInHome, id: string) => string, live: Account | null): Promise<EarlierRecord[]> {
  const records: EarlierRecord[] = [];
  for (const home of homes) {
    const file = join(home.root, 'managed-live-account.json');
    const state = await readLiveState(paths, file);
    if (!state) continue;
    records.push({ home, state: { ...state, account: accountOf(home, state.connectionId) },
      rank: [Number(state.identity === live?.identity), Number(state.connectionId !== NATIVE), (await stat(file)).mtimeMs] });
  }
  return records.sort((a, b) => b.rank[0]! - a.rank[0]! || b.rank[1]! - a.rank[1]! || b.rank[2]! - a.rank[2]!);
}

/** 记下活动根里的登录是谁的;说不出是谁的(null)就另存副本,留成没登录。 */
async function recordOwner(paths: ClaudeAuthSlotPaths, live: Account | null, owner: Omit<LiveState, 'identity'> & { identity?: string } | null): Promise<void> {
  const identity = owner?.identity ?? live?.identity;
  if (identity === undefined) return;
  if (owner) return recordLiveState(paths, { ...owner, identity });
  await underSwapLocks(paths, paths.vaultRoot(NATIVE), async () => {
    const liveText = await paths.store.read(native(paths));
    await backUpLive(paths, liveText);
    await putLive(paths, liveText, null, null);
  });
}

/**
 * 从前每个存放目录里各有一条记录,不写咕咕账号。只在新记录还没有时认一次:
 * - 和活动根里的 Claude 账号对得上的那条就是主人,几条都对得上取最新的。
 * - 各账号有自己的目录、而且不止一个账号时:只认写着账号自己添加的连接的记录,写着原生的说不出是谁登的;
 *   一条都对不上,活动根里的归升级前最后在用的账号(它用的本来就是这份);
 *   不知道是谁,就另存副本、活动根留成没登录。保管着的原生登录说不出是谁的,也另存副本,要用就重新登录。
 * - 账号共用一个目录时照旧共用原生登录,只有与另一个咕咕账号的连接是同一个 Claude 账号的不再用。
 */
async function adoptEarlierRecords(paths: ClaudeAuthSlotPaths, connectionIds: readonly string[]): Promise<void> {
  const { homes } = paths;
  if (!homes || await readLiveState(paths)) return;
  const list = await homes.list(), mixed = await homes.mixed(), own = !list.some((entry) => entry.root === homes.shared);
  const accountOf = (home: ClaudeSignInHome, id: string) =>
    home.root !== homes.shared ? home.account : id === NATIVE || connectionIds.includes(id) ? paths.account : '';
  const live = await readAccount(paths.nativeGlobalConfig);
  const records = await earlierRecords(paths, own ? [...list, { account: '', root: homes.shared }] : list, accountOf, live);
  const last = await lastAccountBefore(paths);
  const several = own && new Set([...list.map((entry) => entry.account), last || paths.account]).size > 1;
  const held = several
    ? records.find(({ state }) => state.connectionId !== NATIVE && (!live || state.identity === live.identity)) : records[0];
  // 只有一个账号又没有记录 = 从没换过,活动根里就是它的原生登录。
  if (!held && !several) return;
  const elsewhere = async (home: ClaudeSignInHome | undefined, identity: string) => {
    for (const other of list) {
      const id = other.root !== home?.root || mixed ? await connectionOf(other.root, identity) : null;
      if (id) return { account: accountOf(other, id), connectionId: id };
    }
    return null;
  };
  // 搬家时从共用目录给了最后在用的账号的(window-data-carry.ts),不算说不出。
  const brought = await claudeIdentityAt(join(homes.shared, claudeVaultName(NATIVE), '.claude'));
  const unnamed = (home: ClaudeSignInHome, identity: string) => several && !(home.account === homes.sharedOwner && identity === brought)
    && !records.some(({ home: { root }, state }) => root === home.root && state.connectionId === NATIVE && state.identity === identity);
  for (const home of list) {
    await retireNative(paths, home.root, async (identity) => unnamed(home, identity) || await elsewhere(home, identity) !== null);
  }
  const other = live && (held?.state.connectionId ?? NATIVE) === NATIVE ? await elsewhere(held?.home, live.identity) : null;
  await recordOwner(paths, live, other ?? held?.state ?? (last ? { account: last, connectionId: NATIVE } : null));
}

/** 活动根里的登录存回它主人的保管目录;那里已经有更新的就不动。活动根里已经退出了,存着的旧的也去掉。 */
async function saveBack(paths: ClaudeAuthSlotPaths, owner: Owner, liveText: string | null, account: Account | null): Promise<void> {
  const oauth = oauthOf(liveText);
  if (!oauth && !await signedOutInPlace(paths, owner, liveText)) return;
  const retries = paths.lockRetries ?? DEFAULT_LOCK_RETRIES;
  const release = await lockStorage(owner.root, retries);
  try {
    const saved = await paths.store.read(vaultAt(owner.root));
    if (!oauth) {
      if (!oauthOf(saved)) return;
      await paths.store.updateExisting(vaultAt(owner.root), withoutOauth);
      return await mergeAccount(configAt(owner.root), null, retries);
    }
    if (oauthIsOlder(oauth, oauthOf(saved))) return;
    await paths.store.write(vaultAt(owner.root), withOauth(saved, oauth));
    if (account) await mergeAccount(configAt(owner.root), account.fields, retries);
  } finally {
    await release();
  }
}

async function swapUnderLock(
  paths: ClaudeAuthSlotPaths,
  connectionIds: readonly string[],
  targetId: string,
  currentId: string | null,
  { migration, signedOutAllowed }: ActivateOptions,
): Promise<void> {
  const retries = paths.lockRetries ?? DEFAULT_LOCK_RETRIES;
  // 拿到锁之后重新认一次:等锁期间 CLI 可能刚刷新完、或用户刚在终端里换了登录。
  const owner = await claudeLiveOwner(paths, connectionIds, currentId);
  const liveAccount = await readAccount(paths.nativeGlobalConfig);
  if (migration && (owner?.connectionId !== currentId || liveAccount?.identity !== migration.expectedIdentity)) {
    throw new Error('Claude sign-in changed; retry migration');
  }
  if (await inPlace(paths, owner, targetId)) return keepInPlace(paths, targetId);
  const incomingText = await paths.store.read(vault(paths, targetId));
  const savedOauth = oauthOf(incomingText);
  const savedAccount = await readAccount(vaultConfig(paths, targetId));
  const usable = savedOauth !== null && savedAccount !== null;
  const emptyNative = Boolean(migration && !savedAccount && (!incomingText || (parseCredential(incomingText) && !savedOauth)));
  if (!usable && !emptyNative && !signedOutAllowed) {
    throw new Error('The selected Claude account has no saved sign-in; sign in to it again');
  }
  const [incomingOauth, incomingAccount] = usable ? [savedOauth, savedAccount] : [null, null];
  const liveText = await paths.store.read(native(paths));
  const liveOauth = oauthOf(liveText);
  if (migration && !liveOauth) throw new Error('The previous Gugu account has no saved Claude sign-in');
  // 主人就是目标:它保管目录里那份更新,活动根里这份作废,不用存回。
  if (owner?.root !== paths.vaultRoot(targetId)) {
    if (owner) await saveBack(paths, owner, liveText, liveAccount);
    else if (liveText !== null) await backUp(paths.backupDir, liveText, liveAccount);
  }
  // 先记下正在换成谁,再动活动根:换过就一定有记录,claudeLiveOwner 才能把「没有记录」当成从没换过。
  const previous = await readLiveState(paths);
  const next = { connectionId: targetId, identity: incomingAccount?.identity ?? '',
    ...(migration && incomingAccount ? { nativeVaultCleanup: true as const } : {}) };
  await recordLiveState(paths, { ...next, pending: true });
  try {
    await putLive(paths, liveText, incomingOauth, incomingAccount);
    await recordLiveState(paths, next);
  } catch (error) {
    // 凭据与账号信息要一起换:哪一步没成(含凭据本身没写完整),都把原来的凭据、账号信息和记录放回去,
    // ❌ 留一个「凭据是 B、账号信息是 A」或半份凭据的状态。放不回去就留着 `pending`,下一次接着换完。
    try {
      if (liveText !== null) await paths.store.write(native(paths), liveText);
      else await paths.store.updateExisting(native(paths), withoutOauth);
      await mergeAccount(paths.nativeGlobalConfig, liveAccount?.fields ?? null, retries);
      await (previous ? recordLiveState(paths, previous) : rm(paths.liveStateFile, { force: true }));
    } catch (rollback) {
      log.warn('Claude sign-in switch failed and could not be undone; the next use finishes it', { file: paths.liveStateFile, connectionId: targetId, error: String(rollback) });
    }
    throw error;
  }
}

/** 要在活动根里登录或退出这个连接(活动根正归它用):之后里面登的是谁都是它的,换了一个 Claude 账号也是。 */
export async function ownLiveRootForLogin(paths: ClaudeAuthSlotPaths, connectionId: string): Promise<void> {
  const recorded = await readLiveState(paths);
  // 没有记录 = 从没换过,活动根里登的本来就是原生的。
  if (recorded && !recorded.pending) await recordLiveState(paths, { connectionId, identity: '', boundForLogin: true });
}

/** 这个连接的保管目录里有没有一份能换进来的登录(切换前先问,免得白白停掉在跑的会话)。 */
export async function claudeSignInSaved(paths: ClaudeAuthSlotPaths, connectionId: string): Promise<boolean> {
  return Boolean(oauthOf(await paths.store.read(vault(paths, connectionId)))) && Boolean(await readAccount(vaultConfig(paths, connectionId)));
}

/** 一个配置根里登着的 Claude 账号。 */
export const readAccountAt = (root: string): Promise<Account | null> => readAccount(configAt(root));
export const claudeIdentityAt = async (root: string): Promise<string | null> => (await readAccountAt(root))?.identity ?? null;

/** 保管目录要存在(`claude auth login` 以它为配置根;凭据落钥匙串条目或其下的 `.credentials.json`)。 */
export async function ensureClaudeVault(root: string): Promise<void> {
  await mkdir(root, { recursive: true, mode: 0o700 });
}

function restoredVaultAccountMismatch(saved: Account | null, recorded: LiveState): boolean {
  return saved ? saved.identity !== recorded.identity : !recorded.nativeVaultCleanup;
}

async function cleanRestoredClaudeVault(paths: ClaudeAuthSlotPaths, recorded: LiveState): Promise<boolean> {
  if (!recorded.identity) return false;
  const retries = paths.lockRetries ?? DEFAULT_LOCK_RETRIES;
  const legacy = vault(paths, NATIVE);
  const config = vaultConfig(paths, NATIVE);
  const unverified = () => {
    if (recorded.nativeVaultCleanup) throw new Error('Could not verify the restored Claude terminal sign-in; retry migration');
    return true;
  };
  const stored = await paths.store.read(legacy);
  if (!recorded.nativeVaultCleanup && !oauthOf(stored)) return false;
  const sharedRoot = await realpath(legacy.root).catch(() => null);
  const sharedConfig = await realpath(config).catch(() => null);
  if (sharedRoot && sharedRoot === await realpath(paths.nativeRoot).catch(() => null) ||
    sharedConfig && sharedConfig === await realpath(paths.nativeGlobalConfig).catch(() => null)) return unverified();
  if ((await readAccount(paths.nativeGlobalConfig))?.identity !== recorded.identity) return unverified();
  const releaseNative = await lockCredentials(paths.nativeRoot, retries);
  try {
    const releaseVault = await lockCredentials(legacy.root, retries);
    try {
      const live = await readAccount(paths.nativeGlobalConfig);
      const saved = await readAccount(config);
      if (live?.identity !== recorded.identity || !oauthOf(await paths.store.read(native(paths))) ||
        restoredVaultAccountMismatch(saved, recorded)) return unverified();
      await paths.store.updateExisting(legacy, withoutOauth);
      if (saved) await mergeAccount(config, null, retries);
      if (recorded.nativeVaultCleanup) await recordLiveState(paths, { connectionId: NATIVE, identity: recorded.identity });
      return false;
    } finally {
      await releaseVault();
    }
  } finally {
    await releaseNative();
  }
}

/** Restore the terminal account before the Gugu-owned account leaves the former shared slot. */
export async function restoreClaudeTerminalForMigration(paths: ClaudeAuthSlotPaths, ids: readonly string[]) {
  const recorded = await readLiveState(paths);
  if (!recorded) return { terminalNeedsSignIn: false, relogin: null };
  if (recorded.connectionId === NATIVE) {
    const legacyVaultUnverified = await cleanRestoredClaudeVault(paths, recorded);
    return { terminalNeedsSignIn: recorded.identity === '', relogin: null, ...(legacyVaultUnverified ? { legacyVaultUnverified } : {}) };
  }
  if (!ids.includes(recorded.connectionId) || (await readAccount(paths.nativeGlobalConfig))?.identity !== recorded.identity) {
    return { terminalNeedsSignIn: false, relogin: recorded.connectionId };
  }
  await activateClaudeAccount(paths, ids, NATIVE, recorded.connectionId, { migration: { expectedIdentity: recorded.identity } });
  const restored = await readLiveState(paths);
  if (!restored || restored.connectionId !== NATIVE) throw new Error('Could not verify the restored Claude terminal sign-in; retry migration');
  await cleanRestoredClaudeVault(paths, restored);
  return { terminalNeedsSignIn: restored.identity === '', relogin: null, moved: recorded };
}

/** Copy only the CLI account in use, leaving MCP credentials in their original store. */
export async function copyClaudeUpgradeSignIn(previous: ClaudeAuthSlotPaths, managed: ClaudeAuthSlotPaths, connectionId: string, vaultIdentity?: string): Promise<boolean | undefined> {
  const account = await readAccount(previous.nativeGlobalConfig);
  const oauth = oauthOf(await previous.store.read(native(previous)));
  if (!account) return connectionId === NATIVE && !oauth ? undefined : false;
  const state = await readLiveState(previous);
  if (vaultIdentity ? account.identity !== vaultIdentity
    : connectionId !== NATIVE && (state?.connectionId !== connectionId || state.identity !== account.identity)) return false;
  if (!oauth || (await readAccount(previous.nativeGlobalConfig))?.identity !== account.identity) return false;
  const target = await managed.store.read(native(managed));
  const targetOauth = oauthOf(target);
  const targetAccount = await readAccount(managed.nativeGlobalConfig);
  if (targetAccount ? targetAccount.identity !== account.identity : targetOauth && JSON.stringify(targetOauth) !== JSON.stringify(oauth)) return false;
  if (!targetOauth) await managed.store.write(native(managed), withOauth(target, oauth));
  await mergeAccount(managed.nativeGlobalConfig, account.fields, managed.lockRetries ?? DEFAULT_LOCK_RETRIES);
  await recordLiveState(managed, { connectionId, identity: account.identity });
  return true;
}
