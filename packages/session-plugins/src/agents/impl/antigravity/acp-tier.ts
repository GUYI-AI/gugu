import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { execFile } from '@gugu/core/local/childProcess';
import { promisify } from 'node:util';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnOwnedChild } from '@gugu/session-core/exec';
import { AcpProbeRpcClient } from '@gugu/session-core/acp/node';
import type { AgentAuthContext } from '@gugu/session-core/agents/plugins';
import { log } from '@gugu/session-shared/logger';

const TIMEOUT_MS = 15_000;
const CACHE_FILE = '.gugu-cli-tier.json';
const requests = new Map<string, Promise<AgyAcpTier>>();
class SignedOutError extends Error {}
type AgyAcpTier = { kind: 'tier'; name: string; asOf?: number } | { kind: 'not-signed-in' } | null;
type TierContext = Pick<AgentAuthContext, 'cli' | 'env' | 'exec'>;

/** Keep only the vendor's display name, never account or token metadata. */
export function tierNameFromAcpResponse(response: unknown): string | null {
  const name = (response as { _meta?: { antigravity?: { tier?: { name?: unknown } } } } | null)?._meta?.antigravity?.tier?.name;
  return typeof name === 'string' && name.trim() && name.length <= 200 && !/[\x00-\x1f\x7f]/.test(name)
    ? name.trim() : null;
}

/** The account generation includes file-backed credentials and macOS keychain metadata, never its password. */
export async function accountFingerprint(ctx: TierContext): Promise<string | null> {
  // Secret Service can switch accounts without touching the managed settings or token file.
  // Without a reliable identity, even a cached response from an open session may belong to a previous account.
  if (process.platform === 'linux' && !ctx.env.SSH_CONNECTION?.trim()) return null;
  const root = ctx.env.GEMINI_HOME!;
  const hash = createHash('sha256').update(root).update(await realpath(ctx.cli).catch(() => ctx.cli));
  for (const relative of ['antigravity-cli/settings.json', 'antigravity-cli/antigravity-oauth-token']) {
    const info = await stat(join(root, relative)).catch(() => null);
    hash.update(relative).update(info ? `${info.ino}:${info.size}:${info.mtimeMs}` : 'absent');
  }
  if (process.platform === 'darwin' && !ctx.env.SSH_CONNECTION?.trim()) {
    const metadata = await ctx.exec('/usr/bin/security', ['find-generic-password', '-s', 'gemini', '-a', 'antigravity'], { timeout: 5_000 })
      .then(result => result.stdout, () => 'absent');
    hash.update(metadata);
  }
  return hash.digest('hex');
}

async function cached(ctx: TierContext, fingerprint: string): Promise<AgyAcpTier> {
  try {
    const value: { fingerprint: string; name: string; asOf: number } = JSON.parse(await readFile(join(ctx.env.GEMINI_HOME!, CACHE_FILE), 'utf8'));
    const name = tierNameFromAcpResponse({ _meta: { antigravity: { tier: { name: value.name } } } });
    return value.fingerprint === fingerprint && name && Number.isFinite(value.asOf)
      ? { kind: 'tier', name, asOf: value.asOf } : null;
  } catch { return null; }
}

/** Local credential metadata and an account-scoped cache only; no CLI/network query on a warm plan read. */
export async function readCachedAgyTier(ctx: AgentAuthContext): Promise<AgyAcpTier> {
  if (!ctx.env.GEMINI_HOME?.trim()) return null;
  const fingerprint = await accountFingerprint(ctx);
  return fingerprint ? cached(ctx, fingerprint) : null;
}

async function save(ctx: TierContext, fingerprint: string, name: string): Promise<void> {
  const target = join(ctx.env.GEMINI_HOME!, CACHE_FILE);
  const staging = `${target}.${randomUUID()}.tmp`;
  await writeFile(staging, JSON.stringify({ fingerprint, name, asOf: Date.now() }), { mode: 0o600 });
  await rename(staging, target);
}

/**
 * Each real conversation open refreshes its account's tier without starting another process. The account generation
 * is taken before the open request leaves; a response that arrives after it changed (another account signed in, or
 * signed out) belongs to no current account and is dropped.
 */
export async function bindAgyTierObservation(
  ctx: Pick<AgentAuthContext, 'cli' | 'env'>,
  execute: AgentAuthContext['exec'] = async (command, args, options) => promisify(execFile)(command, args ?? [], { ...options, encoding: 'utf8' }),
): Promise<(response: unknown) => Promise<void>> {
  const context = { ...ctx, exec: execute };
  const opened = ctx.env.GEMINI_HOME?.trim() ? await accountFingerprint(context) : null;
  return async (response) => {
    const name = tierNameFromAcpResponse(response);
    if (!opened || !name || await accountFingerprint(context) !== opened) return;
    await save(context, opened, name);
  };
}

/**
 * A probe owns its conversation and cache directories. On POSIX, link the file credential to preserve refresh.
 * Its MCP configuration is empty: agy starts every configured MCP server on any command, a signed-out `agy models`
 * included (2026-11-10, measured), and a person's `npx …@latest` servers would each run on every status read.
 */
export async function createAgyProbeRoot(managed: string, scratch: string): Promise<string> {
  const root = join(scratch, '.gemini');
  await mkdir(join(root, 'config'), { recursive: true });
  await mkdir(join(root, 'antigravity-cli', 'conversations'), { recursive: true });
  for (const entry of await readdir(managed, { withFileTypes: true })) {
    if (entry.isFile() && !entry.name.startsWith('.gugu-')) await copyFile(join(managed, entry.name), join(root, entry.name));
  }
  const cli = join(managed, 'antigravity-cli');
  for (const entry of await readdir(cli, { withFileTypes: true }).catch(() => [])) {
    const source = join(cli, entry.name); const target = join(root, 'antigravity-cli', entry.name);
    // A saved account's vault links `brain` and `conversations` to the shared directories; only files are copied.
    if (!(await stat(source)).isFile()) continue;
    if (entry.name === 'antigravity-oauth-token' && process.platform !== 'win32') await symlink(source, target);
    else await copyFile(source, target);
  }
  await writeFile(join(root, 'config', 'mcp_config.json'), '{"mcpServers":{}}\n', { mode: 0o600 });
  return root;
}

/**
 * A probe profile in `scratch` for agy commands that take no `--gemini-dir` (`agy models`, interactive agy); returns the
 * environment that points agy at it.
 *
 * Those commands find their root only under the home directory. With `GEMINI_HOME` naming a fresh root, agy 1.5.32 still
 * created the real `$HOME/.gemini` (Linux, macOS) and `%USERPROFILE%\\.gemini` (Windows); `agy acp --gemini-dir` left
 * the home untouched and `agy --version` writes nothing. So the probe's home is `scratch`, whose `.gemini` is the probe
 * root (`createAgyProbeRoot`), and the person's own `~/.gemini`, its MCP servers included, is never read or written.
 *
 * macOS: `security`, which agy uses for its keychain sign-in, finds the login keychain through `HOME`; `Library/Keychains`
 * links to the real one, as the terminal leg's launcher does (`ANTIGRAVITY_LAUNCH_SCRIPT`).
 */
export async function createAgyProbeProfile(managed: string, scratch: string): Promise<Record<string, string>> {
  const root = await createAgyProbeRoot(managed, scratch);
  const keychains = join(homedir(), 'Library', 'Keychains');
  if (process.platform === 'darwin' && await stat(keychains).then(info => info.isDirectory(), () => false)) {
    await mkdir(join(scratch, 'Library'), { recursive: true });
    await symlink(keychains, join(scratch, 'Library', 'Keychains'));
  }
  return { HOME: scratch, USERPROFILE: scratch, GEMINI_HOME: root };
}

/** Reuse or coalesce reads only while their credential identity is detectable. */
export async function readAgyAcpTier(ctx: AgentAuthContext): Promise<AgyAcpTier> {
  if (!ctx.env.GEMINI_HOME?.trim()) return null;
  const fingerprint = await accountFingerprint(ctx);
  if (!fingerprint) return queryTier(ctx);
  const existing = await cached(ctx, fingerprint);
  if (existing) return existing;
  const pending = requests.get(fingerprint);
  if (pending) return pending;
  const request = queryTier(ctx).then(async tier => {
    if (fingerprint !== await accountFingerprint(ctx)) return null;
    if (tier?.kind === 'tier') {
      await save(ctx, fingerprint, tier.name);
    }
    return tier;
  }).finally(() => requests.delete(fingerprint));
  requests.set(fingerprint, request);
  return request;
}

async function queryTier(ctx: AgentAuthContext): Promise<AgyAcpTier> {
  const scratch = await mkdtemp(join(tmpdir(), 'gugu-agy-tier-'));
  let owned: ReturnType<typeof spawnOwnedChild> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const root = await createAgyProbeRoot(ctx.env.GEMINI_HOME!, scratch);
    owned = spawnOwnedChild(ctx.cli, ['acp', '--stdio', '--gemini-dir', root], {
      cwd: scratch, env: { ...ctx.env, GEMINI_HOME: root, BROWSER: 'true', AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
      stdio: ['pipe', 'pipe', 'pipe'], onError: () => {},
    });
    const rpc = new AcpProbeRpcClient(owned.child as ChildProcessWithoutNullStreams, payload =>
      (payload as { code?: unknown })?.code === -32000 ? new SignedOutError('Antigravity requires sign-in') : new Error('Antigravity tier unavailable'));
    return await Promise.race([
      (async () => {
        const initialized = await rpc.request('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'gugu', version: '0' } });
        rpc.send({ jsonrpc: '2.0', method: 'initialized', params: {} });
        const advertised = (initialized as { agentCapabilities?: { _meta?: { antigravity?: { tier?: unknown } } } } | null)
          ?.agentCapabilities?._meta?.antigravity?.tier;
        if (advertised !== true) return null;
        const name = tierNameFromAcpResponse(await rpc.request('session/new', { cwd: scratch, mcpServers: [] }));
        return name ? { kind: 'tier' as const, name } : null;
      })(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Antigravity tier probe timed out')), TIMEOUT_MS); }),
    ]);
  } catch (error) {
    if (error instanceof SignedOutError) return { kind: 'not-signed-in' };
    // The row then says the tier is unknown; the cause belongs in the log, not swallowed.
    log.warn('Antigravity tier probe failed', { error });
    return null;
  } finally {
    clearTimeout(timer);
    // A tree that will not stop is its own fact; the tier was already read (same as the model catalog probe).
    try { await owned?.stop({ graceMs: 500 }); }
    catch (error) { log.error('Antigravity tier probe process tree did not stop (reading kept)', { pid: owned?.child.pid, error }); }
    finally { await rm(scratch, { recursive: true, force: true }); }
  }
}
