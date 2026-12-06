import { promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import { agentHomeSegments, type ResolvedAgentHome } from '../capabilities/config-root';
import type { AgentInjectionMode, AgentConfigRoot } from '../capabilities/session-bundle';
import type { PluginFs } from '../../runtime/fs';
import type { AgentHomeProvisioner } from '../plugin-host';
import { createLocalPluginFs } from './local-plugin-fs';
import { readJsonConfig, writeJsonConfig, writeTomlOverlay } from './hook-config';
import { initializeManagedAgentHome } from './agent-home-import';
import { directoryLinkType } from './directory-link';
export * from './agent-home-import';

/**
 * 把独立 home 的落盘侧接给 `AgentPluginHost`。**每个 node 侧 boot 都该用它** ——
 * 各自现搓一份的话,「影子 home 的 fs 锚在哪一层」这种细节会在两处慢慢分叉。
 *
 * 拿不到 `GUGU_HOME` 就返回 `undefined` = 整套不启用(见 `AgentHomeProvisioner` 的注释):
 * ❌ 不猜一个默认路径 —— 猜错了会把配置写到没有运行时会读取的地方。
 */
export function createAgentHomeProvisioner(
  guguHome: string | undefined,
  osHomeDir: string,
  sourceEnv: Record<string, string | undefined>
): AgentHomeProvisioner | undefined {
  const root = guguHome?.trim();
  if (!root) return undefined;
  return {
    provision: async (providerId, injectionMode, spec) => {
      const home = resolveAgentHome({
        providerId,
        injectionMode,
        configRoot: spec,
        guguHome: root,
        osHomeDir,
        sourceEnv,
      });
      if (!home) return null;
      await ensureAgentHome(home);
      return home;
    },
    createFs: (fsRoot) => createLocalPluginFs(fsRoot, { mcpWriteScope: 'owned' }),
  };
}

/**
 * The person's own root of a harness: where its `env` variable for `userPath` points when they set it, else
 * `~/<userPath>`. Readers that scan records take both (a machine that moved its root keeps old sessions in the
 * default one); readers that ask "which one is in use" take the first.
 */
export function personConfigRoots(
  spec: Pick<AgentConfigRoot, 'env' | 'userPath'>,
  env: Record<string, string | undefined>,
  osHomeDir: string
): string[] {
  const roots: string[] = [];
  const variable = rootVariable(spec);
  const moved = variable && env[variable.name]?.trim();
  for (const root of [moved ? join(moved, variable.rest) : undefined, join(osHomeDir, spec.userPath)]) {
    if (root && !roots.includes(root)) roots.push(root);
  }
  return roots;
}

/** The `env` variable whose path is `userPath` or its closest parent, and the rest of `userPath` below it. */
export function rootVariable(spec: Pick<AgentConfigRoot, 'env' | 'userPath'>): { name: string; rest: string } | undefined {
  let best: { name: string; rest: string; depth: number } | undefined;
  for (const [name, rel] of Object.entries(spec.env)) {
    if (name === 'HOME' || !(rel === '' || rel === spec.userPath || spec.userPath.startsWith(`${rel}/`))) continue;
    const depth = rel ? rel.split('/').length : 0;
    if (!best || depth > best.depth) best = { name, rest: rel ? spec.userPath.slice(rel.length + 1) : spec.userPath, depth };
  }
  return best && { name: best.name, rest: best.rest };
}

/**
 * 算出这一家的独立 home。**纯路径拼接** —— 不碰磁盘、不判存在。
 * 没声明 `configRoot` 的家返回 `null` = 沿用用户的配置根,咕咕不为它另持一份。
 *
 * ⚠️ 它住在 helpers(node 侧)而不是 `capabilities/config-root.ts`,是因为要用 `node:path`,
 *    而那个文件进渲染包 —— 理由钉在那边的注释里,❌ 别搬回去。
 */
export function resolveAgentHome(input: {
  providerId: string;
  /**
   * 这一家声明的注入方式。**只有 `'managed-config-root'` 才有独立 home** ——
   * 运行时注入的家在这里就返回 `null`，整份复制那条路它够不到（#4834）。
   * ⚠️ ❌ 别改成「有 configRoot 就算托管」:那正是被判过的隐式推导。
   */
  injectionMode: AgentInjectionMode;
  configRoot: AgentConfigRoot | undefined;
  guguHome: string;
  osHomeDir: string;
  /**
   * 用户自己的环境。⚠️ **要**读:`env` 里定位用户根的那个变量在用户那边设了,就说明他**把自己那份挪过家了** ——
   * 复制的来源得跟着挪,否则咕咕会从一个空的 `~/.kimi-code` 复制,而用户真正的配置在别处。
   * 这跟各家自己的解析式同形(kimi:`env['KIMI_CODE_HOME'] ?? join(osHomeDir, '.kimi-code')`)。
   */
  sourceEnv?: Record<string, string | undefined>;
}): ResolvedAgentHome | null {
  const spec = input.configRoot;
  if (input.injectionMode !== 'managed-config-root') {
    if (spec) {
      // fail loud:两个声明互相矛盾时,❌ 不许猜哪个是真的。
      throw new Error(
        `'${input.providerId}' 声明 injectionMode='${input.injectionMode}' 却又声明了 configRoot —— ` +
          `托管配置根只属于 'managed-config-root' 那一侧。删掉其一(见 product spec)。`
      );
    }
    return null;
  }
  if (!spec) {
    throw new Error(
      `'${input.providerId}' 声明 injectionMode='managed-config-root' 却没有 configRoot —— ` +
        `托管这一侧必须说清托管的是哪一份配置根。`
    );
  }
  if (!input.guguHome.trim()) {
    // fail loud:静默退回用户那份 = 登录写一处、会话读另一处,而两边都不报错。
    throw new Error(
      `独立 home 需要 GUGU_HOME:'${input.providerId}' 声明了 configRoot,但调用方没给咕咕的数据根`
    );
  }
  const segments = agentHomeSegments(input.providerId, spec.userPath);
  // 影子 home = 布局里除掉 userPath 那几段之后剩下的部分。
  const shadowSegments = segments.slice(0, 2);
  const shadowHome = join(input.guguHome, ...shadowSegments);
  const userConfigRoot = personConfigRoots(spec, input.sourceEnv ?? {}, input.osHomeDir)[0];
  const moved = userConfigRoot !== join(input.osHomeDir, spec.userPath);
  const person = (path: string) => path.startsWith('~/') ? join(input.osHomeDir, path.slice(2)) : join(userConfigRoot, path);
  const configRoot = join(input.guguHome, ...segments);
  return {
    providerId: input.providerId,
    env: Object.fromEntries(Object.entries(spec.env).map(([name, rel]) => [name, join(shadowHome, rel)])),
    ...(spec.signIn ? { signIn: {
      links: (spec.signIn.link ?? []).map((declared) => {
        const path = declared.replace(/\/$/, '');
        return { source: person(path), target: path.startsWith('~/') ? join(shadowHome, path.slice(2)) : join(configRoot, path),
          directory: declared.endsWith('/') };
      }),
      env: Object.fromEntries(Object.entries(spec.signIn.env ?? {}).map(([name, path]) => [name, person(path)])),
      keys: spec.signIn.keys ?? [],
    } } : {}),
    shadowHome,
    configRoot,
    userConfigRoot,
    osHomeDir: input.osHomeDir,
    carryExclusions: spec.carryExclusions.map((entry) => entry.path),
    importGroups: spec.importGroups.map((group) => ({ ...group, paths: group.paths.map((entry) => {
      const path = typeof entry === 'string' ? { path: entry } : entry;
      return moved && path.path.startsWith('../') ? { ...path, path: path.path.slice(3) } : entry;
    }) })),
    credentialPaths: spec.credentialPaths.map((entry) => entry.path),
    historySession: spec.historySession,
    upgradeHistory: spec.carryExclusions.filter((entry) => entry.upgradeHistory).map((entry) => entry.path),
    legacyCleanup: spec.legacyCleanup,
    seedFiles: (spec.seedFiles ?? []).map((seed) => ({ path: seed.path, content: seed.content })),
    firstRunState: spec.firstRunState ?? [],
  };
}

export type AgentHomeSeed = 'already-present';
export async function ensureAgentHome(home: ResolvedAgentHome): Promise<AgentHomeSeed> {
  await initializeManagedAgentHome(home);
  await writeSeedFiles(home);
  await linkPersonHome(home.shadowHome, home.env, home.osHomeDir);
  return 'already-present';
}

/**
 * The person's git, ssh and keychains stay theirs in a moved home (owner rule for every isolated home). A swapped
 * `HOME` (macOS, Linux) gets links to `.ssh`, `.gitconfig`, `.config/git` and, where they exist (macOS), `Library/Keychains` (where
 * `security` and the harness's own sign-in look); a moved `XDG_CONFIG_HOME` gets `git` (git reads
 * `$XDG_CONFIG_HOME/git/config`). Called for every home a harness runs in: the managed one and an account's own.
 * Something already there is kept (the harness's own, or a link from before); a link to something the person does not
 * have points nowhere, which git and ssh read as no file.
 */
export async function linkPersonHome(shadowHome: string, env: Readonly<Record<string, string>>, osHomeDir: string): Promise<void> {
  const links: { target: string; source: string }[] = [];
  // Windows never swaps HOME (there is no launcher), so a harness there reads the real home itself; its file links
  // would also need a privilege a normal user lacks (EPERM).
  if (env.HOME && process.platform !== 'win32') {
    const keychains = await fs.stat(join(osHomeDir, 'Library', 'Keychains')).then(() => ['Library/Keychains'], () => []);
    for (const path of ['.ssh', '.gitconfig', '.config/git', ...keychains]) links.push({ target: join(shadowHome, path), source: join(osHomeDir, path) });
  } else if (env.XDG_CONFIG_HOME) links.push({ target: join(env.XDG_CONFIG_HOME, 'git'), source: join(osHomeDir, '.config', 'git') });
  for (const { target, source } of links) {
    if (await fs.lstat(target).then(() => true, (error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return false; throw error; })) continue;
    await fs.mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await fs.symlink(source, target, target.endsWith('.gitconfig') ? 'file' : directoryLinkType(source));
  }
}

/** Apply descriptor-declared dynamic trust/onboarding state through the shared write port. */
export async function applyAgentFirstRunState(
  home: ResolvedAgentHome,
  fs: PluginFs,
  cwd: string
): Promise<void> {
  for (const state of home.firstRunState ?? []) {
    const path = typeof state.relPath === 'function'
      ? state.relPath({ cwd, homeRoot: home.configRoot })
      : state.relPath;
    const entries = state.entries({ cwd, homeRoot: home.configRoot });
    if (state.format === 'json') {
      const current = await readJsonConfig(fs, path, 'user');
      await writeJsonConfig(fs, path, mergeStateEntries(current, entries), 'user');
      continue;
    }
    if (state.format === 'toml') {
      await writeTomlOverlay(fs, path, entries);
      continue;
    }
    const raw = (await fs.read(path)) ?? '';
    const lines = raw.length > 0 && !raw.endsWith('\n') ? `${raw}\n` : raw;
    const additions = Object.entries(entries)
      .filter(([key]) => !raw.split(/\r?\n/).includes(key))
      .map(([key, value]) => (value === true ? key : `${key}: ${String(value)}`))
      .join('\n');
    if (additions) await fs.write(path, `${lines}${additions}\n`);
  }
}

function mergeStateEntries(
  current: Record<string, unknown>,
  entries: Record<string, unknown>
): Record<string, unknown> {
  const out = { ...current };
  for (const [key, value] of Object.entries(entries)) {
    const existing = out[key];
    if (Array.isArray(existing) && Array.isArray(value)) {
      out[key] = [...new Set([...existing, ...value])];
    } else if (isRecord(existing) && isRecord(value)) {
      out[key] = mergeStateEntries(existing, value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Descriptor-owned onboarding files are filled only when missing. */
async function writeSeedFiles(home: ResolvedAgentHome): Promise<void> {
  for (const seed of home.seedFiles) {
    const target = join(home.configRoot, seed.path);
    await fs.mkdir(dirname(target), { recursive: true, mode: 0o700 });
    // Exclusive writes preserve existing managed preferences.
    await fs.writeFile(target, seed.content, { flag: 'wx', mode: 0o600 }).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException | null)?.code === 'EEXIST') return;
      throw error;
    });
  }
}
