/**
 * `claude-bridge.ts` 的真实现:读版本、读随包的包、跑随包的 npm、写缓存。逻辑与判断都在那边,
 * 这里只有 IO —— 那边的单测注入假件,不碰 electron、不连网。
 */
import { execFile } from '@gugu/core/local/childProcess';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { app } from 'electron';
import { resolveGuguHome } from '@gugu/core/local/state/paths';
import { execWithStallWatch, resolveBundledNpmInvocation } from '../../../../../foundation/engine-downloader';
import { DOWNLOAD_RETRY, withConfiguredNpmRegistry } from '../../../../../foundation/registry-download';
import { installerEnvironment } from '../../../../../foundation/egress/installer';
import { CLAUDE_BRIDGE_KEY, type ClaudeBridgeDeps } from './claude-bridge';
import { getPlugin } from '../plugin-registry';
import { parseCliVersion, parseCompat, type CompatCheck, type VersionedCompat } from './pairing';
import { versionProbeArgs } from '@gugu/session-core/deps/runtime';
import { LocalExecutionContext } from '@main/core/execution-context/local-execution-context';
import { homePath } from '@gugu/core/local/state/localData';

const COMPAT_PACKAGE = '@gugu-acp/compat';
const BUNDLED_BRIDGE_ALIAS = '@agentclientprotocol/claude-agent-acp';

export function claudeBridgeCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  return homePath(resolveGuguHome(env), 'acp-bridges');
}

/** One `claude --version` per program file: who asks while it runs waits for the same answer; a failed one is not kept. */
const versionReads = new Map<string, Promise<string | null>>();

function execText(command: string, args: string[], env: Record<string, string>, timeoutMs: number): Promise<string> {
  // Windows 上 npm 装的 claude 是 `.cmd` 壳,execFile 不经 shell 跑不了(CVE-2024-27980)。
  const shell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(command);
  const file = shell ? `"${command}"` : command;
  return new Promise((resolve, reject) => {
    execFile(file, args, { env, timeout: timeoutMs, shell, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stderr: String(stderr) }));
      else resolve(String(stdout));
    });
  });
}

type NpmInvocation = Awaited<ReturnType<typeof resolveBundledNpmInvocation>>;

/** The npm settings the user supplied (including user/global npmrc and scope overrides); built-in defaults are omitted. Keep out of logs. */
function npmConfigListing(npm: NpmInvocation, prefixArgs: string[] = []): Promise<string> {
  return execText(npm.command, [...npm.args, 'config', 'list', '--no-long', '--no-json', '--no-color', ...prefixArgs],
    npm.env as Record<string, string>, 30_000);
}

/** Extra args and the environment for an npm command against `registry`; none = the user's own npm config. */
async function npmRegistryRun(npm: NpmInvocation, sourceEnv: NodeJS.ProcessEnv, registry?: string): Promise<{ args: string[]; env: NodeJS.ProcessEnv }> {
  if (!registry) return { args: [], env: npm.env };
  return {
    args: ['--registry', registry, `--fetch-retries=${DOWNLOAD_RETRY.retries}`, `--fetch-retry-factor=${DOWNLOAD_RETRY.factor}`,
      `--fetch-retry-mintimeout=${DOWNLOAD_RETRY.minTimeout}`, `--fetch-retry-maxtimeout=${DOWNLOAD_RETRY.maxTimeout}`],
    env: { ...await installerEnvironment(registry, sourceEnv), ELECTRON_RUN_AS_NODE: '1' },
  };
}

function compatFromPackageJson(pkg: { version?: unknown; gugu?: { compat?: unknown } }): VersionedCompat {
  if (typeof pkg.version !== 'string') throw new Error(`${COMPAT_PACKAGE} package.json has no version`);
  return { compatVersion: pkg.version, table: parseCompat(pkg.gugu?.compat) };
}

export const realClaudeBridgeDeps: ClaudeBridgeDeps = {
  async probeCliVersion(cliPath, env) {
    let key = cliPath;
    try {
      const st = statSync(cliPath);
      key = `${cliPath}\u0000${st.mtimeMs}\u0000${st.size}`;
    } catch {
      /* 读不到 stat 就不记忆 */
    }
    const known = versionReads.get(key);
    if (known) return known;
    const read = (async () => {
      const out = await execText(cliPath, await versionProbeArgs(cliPath, ['--version'], new LocalExecutionContext()), env, 30_000);
      return parseCliVersion(out, getPlugin('claude').capabilities.hostDependency.versionLine);
    })();
    versionReads.set(key, read);
    const forget = () => { versionReads.delete(key); };
    void read.then(key === cliPath ? forget : undefined, forget);
    return read;
  },
  readBundled() {
    const req = createRequire(join(app.getAppPath(), 'package.json'));
    const bridgePkg = req(`${BUNDLED_BRIDGE_ALIAS}/package.json`) as { version: string };
    const compatPkg = req(`${COMPAT_PACKAGE}/package.json`) as { version?: unknown; gugu?: { compat?: unknown } };
    return { bridgeVersion: bridgePkg.version, compat: compatFromPackageJson(compatPkg) };
  },
  async fetchLatestCompat(env) {
    // 走随包的 npm,与装桥同一个 registry 判断:用户配了 registry 就用他的,没配先镜像。
    const sourceEnv = { ...process.env, ...env };
    const npm = await resolveBundledNpmInvocation(sourceEnv, app.getAppPath());
    const spec = `${COMPAT_PACKAGE}@latest`;
    const out = await withConfiguredNpmRegistry(await npmConfigListing(npm), spec, async (registry) => {
      const run = await npmRegistryRun(npm, sourceEnv, registry);
      return execText(npm.command, [...npm.args, 'view', spec, 'version', 'gugu', '--json', ...run.args], run.env as Record<string, string>, 60_000);
    });
    return compatFromPackageJson(JSON.parse(out) as { version?: unknown; gugu?: { compat?: unknown } });
  },
  readCache(cacheDir) {
    const file = join(cacheDir, 'compat-cache.json');
    if (!existsSync(file)) return { compat: null, lastCheck: null };
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { compat?: { compatVersion: string; table: unknown } | null; lastCheck?: CompatCheck | null };
    return {
      compat: raw.compat ? { compatVersion: raw.compat.compatVersion, table: parseCompat(raw.compat.table) } : null,
      lastCheck: raw.lastCheck ?? null,
    };
  },
  writeCache(cacheDir, data) {
    mkdirSync(cacheDir, { recursive: true });
    const file = join(cacheDir, 'compat-cache.json');
    const tmp = `${file}.${randomUUID()}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
    renameSync(tmp, file);
  },
  async installBridge(spec, destDir, env) {
    const parent = join(destDir, '..');
    mkdirSync(parent, { recursive: true });
    const sourceEnv = { ...process.env, ...env };
    const npm = await resolveBundledNpmInvocation(sourceEnv, app.getAppPath());
    const root = join(parent, `.staging-${CLAUDE_BRIDGE_KEY}-${randomUUID()}`);
    mkdirSync(root);
    try {
      const staging = await withConfiguredNpmRegistry(await npmConfigListing(npm, ['--prefix', root]), spec, async (registry) => {
        const staging = join(root, randomUUID());
        mkdirSync(staging);
        const npmCache = join(staging, '.npm-cache');
        const run = await npmRegistryRun(npm, sourceEnv, registry);
        // The paired bridge runs the user's Claude; omit the SDK's optional native binary.
        await execWithStallWatch(npm.command,
          [...npm.args, 'install', '--prefix', staging, '--no-save', '--no-package-lock', '--omit=optional', '--omit=dev',
            '--no-audit', '--no-fund', '--cache', npmCache, ...run.args, spec], { env: run.env }, staging);
        rmSync(npmCache, { recursive: true, force: true });
        return staging;
      });
      if (existsSync(destDir)) rmSync(destDir, { recursive: true, force: true });
      renameSync(staging, destDir);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  exists: (p) => existsSync(p),
  now: () => Date.now(),
};
