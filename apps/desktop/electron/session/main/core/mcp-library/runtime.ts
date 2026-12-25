// The programs a directory connector starts with (`npx`, `uvx`, `docker`). The person's own are used as they are; only
// when a computer has none that works does Gugu put a pinned Node or uv into its own folder, once for all connectors.
// Nothing here changes the person's PATH or their own settings: the connector's command points at Gugu's launcher.

import { execInProcessGroup } from '@gugu/session-core/exec';
import { MANAGED_NODE_VERSION } from '@gugu/session-core/agents/plugins/helpers';
import { access, chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { log } from '@main/lib/logger';
import { ownedStdioEnv } from '@main/core/mcp/owned-stdio-transport';
import { managedAgentPrefix } from '../dependencies/managed-agent-home';
import { replaceManagedLauncher } from '../dependencies/managed-launcher-publication';
import { sampleInstallArchive } from '../dependencies/install-source-race';
import { createInstallTransport } from '../dependencies/install-source-transport';
import { bundledMisePath, miseEnvironment } from '../dependencies/mise-installer';
import { buildAgentEnv } from '@main/core/pty/pty-env';
import { installerEnvironment } from '../../../../foundation/egress/installer';
import { miseProgress, runMiseProcess } from '../../../../foundation/mise-process';
import type { LibraryMcpInstallProgress } from '@shared/mcp-library';

export type ConnectorRuntime = 'node' | 'uv';

/** Older Node cannot run today's MCP servers (the official SDK asks for 18). */
const OLDEST_NODE_MAJOR = 18;
const PROBE_MS = 20_000;
/** A program just unpacked: an antivirus reads every file of it before the first run answers (minutes on Windows). */
const FIRST_RUN_MS = 3 * 60_000;
/** Python is thousands of small files: fifteen minutes where an antivirus reads each as it is written. */
const PYTHON_MS = 15 * 60_000;
const PYTHON_VERSION = '3.12';
const DOWNLOAD_MS = 10 * 60_000;
const SAMPLE_MS = 5_000;

const UV_VERSION = '0.14.0';
/** The official wheels on PyPI, which the China mirrors carry byte for byte: path under `packages/`, then sha256. */
const UV_WHEELS: Record<string, readonly [string, string]> = {
  'darwin-arm64': ['4f/b6/53273f03693939d28b735d44d37dadd578187efefab8f91e1b3fdfb5dbfe/uv-0.14.0-py3-none-macosx_11_0_arm64.whl',
    'facb765f1064d5831935155ff350e181a691aeb57671edac3df03e4fc19c43ee'],
  'darwin-x64': ['cc/44/25800c67dc2bfc113b878c51d46efb9de2db785315106197530caa393fdf/uv-0.14.0-py3-none-macosx_10_12_x86_64.whl',
    '278b26679b8213678e50c675d44fe374086ae4451c10503021fba1745af1317f'],
  'win32-x64': ['bf/58/06a44d31faa6c149eb8ff52b5f8788a1a7ab49a99600d648c49c96d0f53d/uv-0.14.0-py3-none-win_amd64.whl',
    'bf2aa77b0798ddc74520593c4a89f37deca603761eec08a792587a934f42ecb3'],
  'win32-arm64': ['e6/65/a1ecdbc0a69e69aaa5774e78c91db1574936e6a0c28de130b3e23f28ca23/uv-0.14.0-py3-none-win_arm64.whl',
    'f16a8c333b11056609b5827f2ea7fe863fd73b6110cc8626bcb4ff1e848f34c5'],
  'linux-x64': ['82/2e/71128f4d8235d7d82560f0c9ab305f26880a2122e4402f464dff7aae14f1/uv-0.14.0-py3-none-manylinux2014_x86_64.manylinux_2_17_x86_64.whl',
    'db600d1278ae358b79cad74f956e1e147a9d234303dbf67c2749bb9f0446bb66'],
  'linux-arm64': ['c3/9c/539451da25a0501c0512317f41678d73a97601e29693ea0737a4b3967c24/uv-0.14.0-py3-none-manylinux2014_aarch64.manylinux_2_17_aarch64.musllinux_1_1_aarch64.whl',
    '8e0f49f43a6b8dffa1101e53543e751f8ef2b89e2554b820dfd556bc4a4ae3c3'],
};

/** Where a runtime and, later, the connector's own packages come from: the upstream, or a copy kept in China. */
export type Source = 'official' | 'china';
const SOURCES: readonly Source[] = ['official', 'china'];

const NODE_DIST: Record<Source, string> = {
  official: 'https://nodejs.org/dist',
  china: 'https://registry.npmmirror.com/-/binary/node',
};
const UV_FILES: Record<Source, string> = {
  official: 'https://files.pythonhosted.org/packages',
  china: 'https://pypi.tuna.tsinghua.edu.cn/packages',
};
/**
 * A computer that needed uv gets its Python from uv too, never whatever it finds (on a Mac, `python3` may be only the
 * stub that asks to install developer tools). 3.12: the version most packages ship ready-built wheels for, so nothing
 * has to be compiled. It is installed with uv, not left to a connector's first start, whose time limit it can outlast.
 */
const RUNTIME_ENV: Record<ConnectorRuntime, Record<string, string>> = {
  node: {},
  uv: { UV_PYTHON_PREFERENCE: 'only-managed', UV_PYTHON: PYTHON_VERSION },
};

/** What the launcher adds when the China copy was the faster one, for the downloads the connector makes itself. */
const CHINA_ENV: Record<ConnectorRuntime, Record<string, string>> = {
  node: { npm_config_registry: 'https://registry.npmmirror.com' },
  uv: {
    // Searched first; PyPI itself stays behind it for what a mirror leaves out. (Tsinghua's has no jcodemunch-mcp.)
    UV_INDEX: 'https://mirrors.aliyun.com/pypi/simple/',
    UV_PYTHON_INSTALL_MIRROR: 'https://registry.npmmirror.com/-/binary/python-build-standalone',
  },
};

export function runtimeOf(command: string | undefined): ConnectorRuntime | null {
  if (command === 'npx') return 'node';
  if (command === 'uvx') return 'uv';
  return null;
}

async function printed(command: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await execInProcessGroup(command, args, { cwd: homedir(), env: ownedStdioEnv(), timeout: PROBE_MS });
    return stdout.trim();
  } catch {
    return null;
  }
}

/** Whether the person's own programs can run it. */
export async function hasOwnRuntime(runtime: ConnectorRuntime): Promise<boolean> {
  if (runtime === 'uv') return (await printed('uvx', ['--version'])) !== null;
  const [node, npx] = await Promise.all([printed('node', ['--version']), printed('npx', ['--version'])]);
  const major = Number(/^v(\d+)\./.exec(node ?? '')?.[1]);
  return npx !== null && major >= OLDEST_NODE_MAJOR;
}

/** A `docker` connector needs the engine running, which Gugu does not install. */
export async function dockerState(): Promise<'running' | 'stopped' | 'missing'> {
  if ((await printed('docker', ['info', '--format', '{{.ServerVersion}}'])) !== null) return 'running';
  if ((await printed('docker', ['--version'])) !== null) return 'stopped';
  // Docker Desktop for Mac puts `docker` on PATH only once it has been opened.
  const app = process.platform === 'darwin' && await access('/Applications/Docker.app').then(() => true, () => false);
  return app ? 'stopped' : 'missing';
}

function nodeArchive(platform: NodeJS.Platform, arch: string): string {
  const name = platform === 'win32' ? 'win' : platform;
  return 'node-v' + MANAGED_NODE_VERSION + '-' + name + '-' + arch + (platform === 'win32' ? '.zip' : '.tar.gz');
}

function uvWheel(): readonly [string, string] {
  const wheel = UV_WHEELS[process.platform + '-' + process.arch];
  if (!wheel) throw new Error('No uv build for ' + process.platform + '-' + process.arch);
  return wheel;
}

function sampleUrl(runtime: ConnectorRuntime, source: Source): string {
  return runtime === 'node'
    ? NODE_DIST[source] + '/v' + MANAGED_NODE_VERSION + '/' + nodeArchive(process.platform, process.arch)
    : UV_FILES[source] + '/' + uvWheel()[0];
}

/** Both sources, the faster first. One that cannot be measured stays as the second try. */
async function rankSources(runtime: ConnectorRuntime, env: NodeJS.ProcessEnv): Promise<Source[]> {
  const transport = createInstallTransport(env);
  const signal = AbortSignal.timeout(SAMPLE_MS);
  const speeds = await Promise.all(SOURCES.map(async (source) => {
    try {
      return (await sampleInstallArchive(sampleUrl(runtime, source), transport.fetch, signal)).bytesPerSecond;
    } catch {
      return 0;
    }
  }));
  return [...SOURCES].sort((a, b) => speeds[SOURCES.indexOf(b)]! - speeds[SOURCES.indexOf(a)]!);
}

const miseRoot = () => path.join(managedAgentPrefix(), 'mise');
export const connectorBinDir = () => path.join(managedAgentPrefix(), 'connector-bin');

type Report = (progress: LibraryMcpInstallProgress) => void;

/** Downloads with the bundled mise (the one that installs agents, so Node is shared with them). Answers the folder. */
async function download(runtime: ConnectorRuntime, source: Source, baseEnv: NodeJS.ProcessEnv, report: Report): Promise<string> {
  const work = path.join(miseRoot(), 'operations', 'connector-' + runtime);
  await mkdir(work, { recursive: true });
  const config = path.join(work, 'global.toml');
  const tool = runtime === 'node' ? 'node@' + MANAGED_NODE_VERSION : 'http:gugu-uv@' + UV_VERSION;
  await writeFile(config, runtime === 'node'
    ? '[tools]\nnode = ' + JSON.stringify(MANAGED_NODE_VERSION) + '\n'
    : [
      '[tools."http:gugu-uv"]',
      'version = ' + JSON.stringify(UV_VERSION),
      'url = ' + JSON.stringify(sampleUrl('uv', source)),
      'checksum = ' + JSON.stringify('sha256:' + uvWheel()[1]),
      'format = "zip"',
      'bin_path = ' + JSON.stringify('uv-' + UV_VERSION + '.data/scripts'),
      '',
    ].join('\n'));
  let env: NodeJS.ProcessEnv = {
    ...miseEnvironment(miseRoot(), config, baseEnv),
    // mise resolves file names against it, so the last folder needs its slash. Never fall back to compiling Node.
    MISE_NODE_MIRROR_URL: NODE_DIST[source] + '/', MISE_NODE_COMPILE: '0',
  };
  env = await installerEnvironment(sampleUrl(runtime, source), env);
  const run = (args: string[]) => runMiseProcess(bundledMisePath(), args, {
    cwd: work, env, signal: AbortSignal.timeout(DOWNLOAD_MS),
    onOutput: (line) => {
      const read = miseProgress(line, 0);
      if (read?.phase === 'installing') report({ step: 'setup' });
      else if (read?.bytesTotal) report({ step: 'runtime', receivedBytes: read.bytesDone ?? 0, totalBytes: read.bytesTotal });
    },
  });
  await run(['install', tool]);
  return run(['where', tool]);
}

/** The program a connector names, inside what was downloaded, and the folder that must be on its PATH. */
function programIn(runtime: ConnectorRuntime, directory: string): { program: string; bin: string } {
  if (runtime === 'uv') {
    const bin = path.join(directory, 'uv-' + UV_VERSION + '.data', 'scripts');
    return { program: path.join(bin, process.platform === 'win32' ? 'uvx.exe' : 'uvx'), bin };
  }
  // Node for Windows keeps its programs at the top; the others under bin/.
  if (process.platform === 'win32') return { program: path.join(directory, 'npx.cmd'), bin: directory };
  return { program: path.join(directory, 'bin', 'npx'), bin: path.join(directory, 'bin') };
}

/**
 * The launcher a connector's command points at. The variables in `defaults` apply only where the person set none.
 * On Windows every path is written relative to the launcher, so a user folder outside ASCII still works.
 */
export function connectorLauncher(
  program: string, bin: string, defaults: Record<string, string>, platform: NodeJS.Platform = process.platform,
  directory: string = connectorBinDir(),
): string {
  if (platform === 'win32') {
    const relative = (target: string) => '%~dp0' + path.win32.relative(directory, target);
    return ['@echo off',
      'set "PATH=' + relative(bin) + ';%PATH%"',
      ...Object.entries(defaults).map(([key, value]) => 'if not defined ' + key + ' set "' + key + '=' + value + '"'),
      '"' + relative(program) + '" %*', ''].join('\r\n');
  }
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  return ['#!/bin/sh',
    'PATH=' + quote(bin) + ':"$PATH"',
    'export PATH',
    ...Object.entries(defaults).flatMap(([key, value]) => [': "${' + key + ':=' + value + '}"', 'export ' + key]),
    'exec ' + quote(program) + ' "$@"', ''].join('\n');
}

/** The person's own npm registry in `~/.npmrc` outranks ours; an environment variable would silently replace it. */
async function launcherDefaults(runtime: ConnectorRuntime, source: Source): Promise<Record<string, string>> {
  const own = RUNTIME_ENV[runtime];
  if (source !== 'china') return own;
  if (runtime === 'node') {
    const npmrc = await readFile(path.join(homedir(), '.npmrc'), 'utf8').catch(() => '');
    if (/^\s*registry\s*=/m.test(npmrc)) return own;
  }
  return { ...own, ...CHINA_ENV[runtime] };
}

async function install(runtime: ConnectorRuntime, report: Report): Promise<string> {
  const launcher = path.join(connectorBinDir(), (runtime === 'node' ? 'npx' : 'uvx') + (process.platform === 'win32' ? '.cmd' : ''));
  const env = buildAgentEnv();
  let failure: unknown;
  for (const source of await rankSources(runtime, miseEnvironment(miseRoot(), path.join(miseRoot(), 'global.toml'), env))) {
    try {
      const { program, bin } = programIn(runtime, await download(runtime, source, env, report));
      if (process.platform !== 'win32') await chmod(program, 0o755);
      // It has to answer from this computer before a connector is pointed at it.
      report({ step: 'setup' });
      const onPath = { ...ownedStdioEnv(), PATH: bin + path.delimiter + ownedStdioEnv().PATH };
      await execInProcessGroup(program, ['--version'], { cwd: homedir(), env: onPath, timeout: FIRST_RUN_MS });
      const defaults = await launcherDefaults(runtime, source);
      if (runtime === 'uv') {
        // For uv to use only: no `python` command for the person, and nothing in the Windows registry.
        await execInProcessGroup(path.join(bin, process.platform === 'win32' ? 'uv.exe' : 'uv'),
          ['python', 'install', PYTHON_VERSION, '--no-bin', '--no-registry'],
          { cwd: homedir(), env: { ...defaults, ...onPath }, timeout: PYTHON_MS });
      }
      await mkdir(connectorBinDir(), { recursive: true });
      const written = launcher + '.tmp';
      await writeFile(written, connectorLauncher(program, bin, defaults));
      await chmod(written, 0o755);
      await replaceManagedLauncher(written, launcher);
      log.info('connector runtime installed', { runtime, source });
      return launcher;
    } catch (error) {
      log.warn('connector runtime download failed', { runtime, source, error: String(error) });
      failure = error;
    }
  }
  throw failure;
}

const installing = new Map<ConnectorRuntime, { done: Promise<string>; listeners: Set<Report> }>();

/** Gugu's own `npx` / `uvx`, downloading what it needs first. Two connectors asking at once share one download. */
export function installRuntime(runtime: ConnectorRuntime, report: Report = () => {}): Promise<string> {
  let pending = installing.get(runtime);
  if (!pending) {
    const listeners = new Set<Report>();
    const done = install(runtime, (progress) => listeners.forEach((listener) => listener(progress)))
      .finally(() => installing.delete(runtime));
    pending = { done, listeners };
    installing.set(runtime, pending);
  }
  pending.listeners.add(report);
  return pending.done;
}
