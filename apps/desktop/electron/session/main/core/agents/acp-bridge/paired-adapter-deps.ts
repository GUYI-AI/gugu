/**
 * `paired-adapter.ts` 的真实现:读版本、读随包的包、跑随包的 npm、写缓存。逻辑与判断都在那边,
 * 这里只有 IO —— 那边的单测注入假件,不碰 electron、不连网。
 */
import { execFile } from '@gugu/core/local/childProcess';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { app } from 'electron';
import { resolveGuguHome } from '@gugu/core/local/state/paths';
import { execWithStallWatch, resolveBundledNpmInvocation } from '../../../../../engine-downloader';
import type { PairedAdapterDeps } from './paired-adapter';
import { parseCliVersion, parseCompat, type CompatCheck, type VersionedCompat } from './pairing';
import { versionProbeArgs } from '@gugu/session-core/deps/runtime';
import { LocalExecutionContext } from '@main/core/execution-context/local-execution-context';

const COMPAT_PACKAGE = '@gugu-acp/compat';
export function adapterCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(resolveGuguHome(env), 'acp-bridges');
}

const versionMemo = new Map<string, string | null>();

function appRequire(): NodeRequire {
  return createRequire(join(app.getAppPath(), 'package.json'));
}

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

function compatFromPackageJson(pkg: { version?: unknown; gugu?: { compat?: unknown } }): VersionedCompat {
  if (typeof pkg.version !== 'string') throw new Error(`${COMPAT_PACKAGE} package.json has no version`);
  return { compatVersion: pkg.version, table: parseCompat(pkg.gugu?.compat) };
}

export const realPairedAdapterDeps: PairedAdapterDeps = {
  async probeCliVersion(cliPath, env, versionLine) {
    let key = cliPath;
    try {
      const st = statSync(cliPath);
      key = `${cliPath}\u0000${st.mtimeMs}\u0000${st.size}`;
    } catch {
      /* 读不到 stat 就不记忆 */
    }
    if (versionMemo.has(key)) return versionMemo.get(key)!;
    const out = await execText(cliPath, await versionProbeArgs(cliPath, ['--version'], new LocalExecutionContext()), env, 30_000);
    const version = parseCliVersion(out, versionLine);
    if (key !== cliPath) versionMemo.set(key, version);
    return version;
  },
  readBundledCompat() {
    const compatPkg = appRequire()(`${COMPAT_PACKAGE}/package.json`) as { version?: unknown; gugu?: { compat?: unknown } };
    return compatFromPackageJson(compatPkg);
  },
  readBundledVersion(alias) {
    const pkg = appRequire()(`${alias}/package.json`) as { version?: unknown };
    if (typeof pkg.version !== 'string') throw new Error(`${alias}/package.json has no version`);
    return pkg.version;
  },
  async fetchLatestCompat(env) {
    // 走随包的 npm:用户的 registry / 镜像 / 代理配置(.npmrc、npm_config_*)照常生效。
    const npm = await resolveBundledNpmInvocation({ ...process.env, ...env }, app.getAppPath());
    const out = await execText(npm.command, [...npm.args, 'view', `${COMPAT_PACKAGE}@latest`, 'version', 'gugu', '--json'], npm.env as Record<string, string>, 60_000);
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
  async installAdapter(spec, destDir, env) {
    const parent = join(destDir, '..');
    mkdirSync(parent, { recursive: true });
    const staging = join(parent, `.staging-${randomUUID()}`);
    mkdirSync(staging, { recursive: true });
    const npmCache = join(staging, '.npm-cache');
    try {
      const npm = await resolveBundledNpmInvocation({ ...process.env, ...env }, app.getAppPath());
      // --omit=optional:不要 SDK 自带的那份原生 CLI(Claude 的 ~200MB)—— 适配器跑的是用户自己那份。
      await execWithStallWatch(
        npm.command,
        [...npm.args, 'install', '--prefix', staging, '--no-save', '--no-package-lock', '--omit=optional', '--omit=dev',
          '--no-audit', '--no-fund', '--cache', npmCache, spec],
        { env: npm.env },
        staging,
      );
      rmSync(npmCache, { recursive: true, force: true });
      if (existsSync(destDir)) rmSync(destDir, { recursive: true, force: true });
      renameSync(staging, destDir);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  },
  exists: (p) => existsSync(p),
  now: () => Date.now(),
};
