import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { spawn } from '@gugu/core/local/childProcess';
import { guguCatalogReasonCode } from '@gugu/session-core/session-record/contract';
import { log } from '@main/lib/logger';
import { constants } from 'node:fs';
import { access, chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

type ConversionHarness = 'claude' | 'codex';
type RouterOptions = {
  executable: string;
  scratchRoot: string;
  harness: ConversionHarness;
  upstream: string;
  /** The custom-model forwarder's token for this app process; the router sends it upstream to the local relay. */
  relayKey: string;
};

type ConversionRouter = {
  endpoint: string;
  pid: number;
  directory: string;
  closed: Promise<void>;
  stop: () => Promise<void>;
};

const formats = { claude: 'openai_chat', codex: 'chat' } satisfies Record<ConversionHarness, string>;
const startupTimeoutMs = 10_000;
const windowsProviderSetupBudgetMs = 30_000;
const stopTimeoutMs = 2_000;

const setupTimeoutReason = {
  'add-provider': 'conversion-add-provider-timeout',
  'switch-provider': 'conversion-switch-provider-timeout',
} as const;
type SetupPhase = keyof typeof setupTimeoutReason;
type StartupPhase = SetupPhase | 'listen';
type StartupReason = (typeof setupTimeoutReason)[SetupPhase] | 'conversion-listen-timeout' | 'conversion-start-failed';

export class ConversionRouterStartError extends Error {
  constructor(
    readonly reason: StartupReason,
    readonly phase: StartupPhase,
    readonly elapsedMs: number,
    readonly exitCode: number | null = null,
  ) {
    super(guguCatalogReasonCode(reason));
  }
}

// @@@converter home - On Windows the binary asks the system for the user's home and ignores HOME and USERPROFILE; only
// CC_SWITCH_TEST_HOME replaces it there. It also ignores a CODEX_HOME that does not exist yet and falls back to ~/.codex,
// which it then rewrites. So the home is named in all three variables and the directories exist before the first command.
async function isolatedEnv(directory: string): Promise<NodeJS.ProcessEnv> {
  const [state, claude, codex] = ['state', 'claude', 'codex'].map((name) => join(directory, name)) as [string, string, string];
  await Promise.all([state, claude, codex].map((path) => mkdir(path, { mode: 0o700 })));
  return {
    HOME: directory,
    USERPROFILE: directory,
    CC_SWITCH_TEST_HOME: directory,
    CC_SWITCH_CONFIG_DIR: state,
    CLAUDE_CONFIG_DIR: claude,
    CODEX_HOME: codex,
    TMPDIR: directory,
    TEMP: directory,
    TMP: directory,
    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
  };
}

function observeExit(child: ChildProcess): Promise<number | null> {
  // Spawn failures also emit close. Keep executable details and child output outside launch errors.
  child.on('error', () => {});
  return new Promise((resolve) => child.once('close', resolve));
}

async function within<T>(operation: Promise<T>, ms: number, failure: () => Error): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(failure()), ms);
  });
  try {
    return await Promise.race([operation, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function stopChild(child: ChildProcess, closed: Promise<number | null>): Promise<void> {
  if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
    child.kill('SIGTERM');
    try {
      await within(closed, stopTimeoutMs, () => new Error('Conversion router did not stop'));
    } catch {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  }
  await within(closed, stopTimeoutMs, () => new Error('Conversion router could not be stopped'));
}

function readBoundEndpoint(stdout: NonNullable<ChildProcess['stdout']>): Promise<string> {
  // The child prints this URL after bind(0). Capture only the address and drain the pipe afterwards.
  return new Promise((resolve) => {
    let tail = '';
    const consume = (chunk: string) => {
      tail += chunk;
      const completeLines = tail.lastIndexOf('\n');
      const match = tail.slice(0, Math.max(completeLines, 0))
        .match(/(?:Listening on|监听地址)\s+(http:\/\/127\.0\.0\.1:[1-9]\d{0,4})\b/);
      if (match) {
        stdout.off('data', consume);
        stdout.resume();
        resolve(match[1]!);
      } else {
        tail = tail.slice(completeLines + 1).slice(-128);
      }
    };
    stdout.setEncoding('utf8').on('data', consume);
  });
}

function providerSettings(harness: ConversionHarness, upstream: URL, relayKey: string): string {
  // Claude mode appends `/v1/chat/completions` to a base URL unless it ends in `/v1`; a trailing `#` makes the binary use
  // the URL as written, so the forwarder route receives the protocol's own `/chat/completions` tail.
  if (harness === 'claude') {
    return JSON.stringify({ env: { ANTHROPIC_BASE_URL: `${upstream.href.replace(/\/$/, '')}/chat/completions#`, ANTHROPIC_AUTH_TOKEN: relayKey } });
  }
  // Codex's field mode sets a default model that the router would force onto every request. Codex appends
  // `/chat/completions` to base_url itself.
  const config = [
    'model_provider = "gugu_conversion"',
    '[model_providers.gugu_conversion]',
    'name = "Gugu conversion"',
    `base_url = ${JSON.stringify(upstream.href.replace(/\/$/, ''))}`,
    'wire_api = "responses"',
    'requires_openai_auth = true',
  ].join('\n');
  return JSON.stringify({ auth: { OPENAI_API_KEY: relayKey }, config });
}

function assertRouterOptions(upstream: URL, options: RouterOptions): void {
  if (upstream.protocol !== 'http:' || upstream.hostname !== '127.0.0.1' || !upstream.port ||
      upstream.username || upstream.password || upstream.search || upstream.hash) {
    throw new Error('The conversion router requires a local relay');
  }
  if (!isAbsolute(options.executable) || !isAbsolute(options.scratchRoot)) {
    throw new Error('The conversion binary and scratch root require absolute paths');
  }
}

/**
 * Runs the pinned foreground converter against a local relay in a private directory.
 * The stock binary has no ingress authentication (owner 11-19: accepted for user-configured third-party models). Its
 * upstream is gugu's custom-model forwarder, so the router holds only the forwarder's per-process token, never a key.
 */
export async function launchConversionRouter(options: RouterOptions): Promise<ConversionRouter> {
  const upstream = new URL(options.upstream);
  assertRouterOptions(upstream, options);
  await access(options.executable, constants.X_OK);
  await mkdir(options.scratchRoot, { mode: 0o700, recursive: true });
  const directory = await mkdtemp(join(options.scratchRoot, 'router-'));
  const config: SpawnOptions = { cwd: directory, env: await isolatedEnv(directory), windowsHide: true };
  const appArgs = ['--app', options.harness];
  let active: { child: ChildProcess; exit: Promise<number | null> } | undefined;
  const configure = async (phase: SetupPhase, args: string[], deadline: number | null) => {
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    const timeout = () => new ConversionRouterStartError(setupTimeoutReason[phase], phase, elapsed());
    let exitCode: number | null = null;
    let outcome: 'finished' | 'failed' | 'timeout' = 'failed';
    try {
      if (deadline !== null && deadline <= started) throw timeout();
      const child = spawn(options.executable, [...appArgs, 'provider', ...args], { ...config, stdio: 'ignore' });
      const exit = observeExit(child);
      active = { child, exit };
      const remaining = deadline === null ? startupTimeoutMs : Math.max(0, deadline - performance.now());
      exitCode = await within(exit, remaining, timeout);
      if (exitCode !== 0) throw new ConversionRouterStartError('conversion-start-failed', phase, elapsed(), exitCode);
      outcome = 'finished';
    } catch (error) {
      if (error instanceof ConversionRouterStartError && error.reason === setupTimeoutReason[phase]) outcome = 'timeout';
      throw error;
    } finally {
      // Standard task logs default to warn. Record both phases without the arguments, settings, or child output.
      log.warn('Local model protocol converter provider setup', { harness: options.harness, phase, elapsedMs: elapsed(), outcome, exitCode });
      if (active) await stopChild(active.child, active.exit);
      active = undefined;
    }
  };
  try {
    await chmod(directory, 0o700);
    // The relay token goes through a private file, never argv, where other local users could read it.
    const settings = join(directory, 'provider.json');
    await writeFile(settings, providerSettings(options.harness, upstream, options.relayKey), { mode: 0o600 });
    // A cold Windows launch can exceed the original command deadline. Both commands share one bounded setup budget.
    const setupDeadline = process.platform === 'win32' ? performance.now() + windowsProviderSetupBudgetMs : null;
    try {
      await configure('add-provider', [
        'add', '--id', 'gugu-local', '--name', 'Gugu conversion', '--config-file', settings, '--api-format', formats[options.harness],
      ], setupDeadline);
    } finally {
      await rm(settings, { force: true });
    }
    await configure('switch-provider', ['switch', 'gugu-local'], setupDeadline);
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    const child = spawn(options.executable, [
      ...appArgs, 'proxy', 'serve', '--listen-address', '127.0.0.1', '--listen-port', '0',
    ], { ...config, stdio: ['ignore', 'pipe', 'ignore'] });
    const exit = observeExit(child);
    active = { child, exit };
    const endpoint = await within(Promise.race([
      readBoundEndpoint(child.stdout),
      exit.then((code) => { throw new ConversionRouterStartError('conversion-start-failed', 'listen', elapsed(), code); }),
    ]), startupTimeoutMs, () => new ConversionRouterStartError('conversion-listen-timeout', 'listen', elapsed()));
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
      throw new ConversionRouterStartError('conversion-start-failed', 'listen', elapsed(), child.exitCode);
    }
    const closed = exit.then(() => rm(directory, { recursive: true, force: true }));
    // The caller can inspect close failures even if the child exits between requests.
    void closed.catch(() => {});
    return {
      endpoint, pid: child.pid, directory, closed,
      stop: async () => { await stopChild(child, exit); await closed; },
    };
  } catch (error) {
    if (active) await stopChild(active.child, active.exit);
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

type RouterEntry = {
  upstream: string;
  relayKey: string;
  started: Promise<ConversionRouter>;
  users: number;
  idleTimer?: ReturnType<typeof setTimeout>;
  stopping?: Promise<void>;
};

export class ConversionRouterPool {
  private readonly entries = new Map<string, RouterEntry>();
  private closing?: Promise<void>;
  get executable(): string { return this.installation.executable; }

  constructor(
    private readonly installation: Pick<RouterOptions, 'executable' | 'scratchRoot'>,
    private readonly idleMs: number,
    private readonly reportCleanupError: (error: unknown) => void,
  ) {}

  async acquire(
    harness: ConversionHarness,
    connectionId: string,
    upstream: string,
    relayKey: string,
  ): Promise<{ router: ConversionRouter; release: () => void }> {
    if (this.closing) throw new Error('The conversion router pool is closing');
    const key = JSON.stringify([harness, connectionId]);
    let entry = this.entries.get(key);
    if (entry?.stopping) {
      await entry.stopping;
      return this.acquire(harness, connectionId, upstream, relayKey);
    }
    if (entry && (entry.upstream !== upstream || entry.relayKey !== relayKey)) {
      throw new Error('The conversion route changed while in use');
    }
    if (!entry) {
      const started = launchConversionRouter({ ...this.installation, harness, upstream, relayKey });
      entry = { upstream, relayKey, started, users: 0 };
      this.entries.set(key, entry);
      const created = entry;
      const forget = () => {
        clearTimeout(created.idleTimer);
        if (this.entries.get(key) === created) this.entries.delete(key);
      };
      void started.then((router) => { void router.closed.then(forget, forget); }, forget);
    }
    clearTimeout(entry.idleTimer);
    entry.users++;
    const acquired = entry;
    const router = await acquired.started;
    if (this.closing) throw new Error('The conversion router pool is closing');
    let released = false;
    return {
      router,
      release: () => {
        if (released) return;
        released = true;
        acquired.users--;
        if (!this.closing && acquired.users === 0 && this.entries.get(key) === acquired) {
          acquired.idleTimer = setTimeout(() => {
            void this.stop(acquired).catch(this.reportCleanupError);
          }, this.idleMs);
        }
      },
    };
  }

  close(): Promise<void> {
    this.closing ??= Promise.resolve().then(async () => {
      const results = await Promise.allSettled([...this.entries.values()].map((entry) => this.stop(entry)));
      const failures = results.flatMap((result) => result.status === 'rejected' ? [result.reason] : []);
      if (failures.length) throw new AggregateError(failures, 'Could not stop all conversion routers');
    });
    return this.closing;
  }

  private stop(entry: RouterEntry): Promise<void> {
    clearTimeout(entry.idleTimer);
    entry.stopping ??= entry.started.then((router) => router.stop(), () => {});
    return entry.stopping;
  }
}

/** Where the pinned binary is: GUGU_CC_SWITCH_BIN (development) > the packaged resources > beside the app (server package, `build:cc-switch`). */
export function ccSwitchCandidates(input: {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  arch: string;
  isPackaged: boolean;
  resourcesPath: string | undefined;
  appPath: string;
}): string[] {
  const exe = input.platform === 'win32' ? 'cc-switch.exe' : 'cc-switch';
  const os = input.platform === 'darwin' ? 'mac' : input.platform === 'win32' ? 'win' : 'linux';
  return [
    input.env.GUGU_CC_SWITCH_BIN?.trim() || '',
    input.isPackaged && input.resourcesPath ? join(input.resourcesPath, 'cc-switch-bundle', exe) : '',
    join(input.appPath, 'cc-switch-bundle', exe),
    join(input.appPath, 'cc-switch-bundle', `${os}-${input.arch}`, exe),
  ].filter(Boolean);
}

export function isConversionHarness(providerId: string): providerId is ConversionHarness {
  return Object.hasOwn(formats, providerId);
}

/** The base URL each harness's own client appends its request path to. */
export function harnessBaseUrl(harness: ConversionHarness, router: Pick<ConversionRouter, 'endpoint'>): string {
  return harness === 'codex' ? `${router.endpoint}/v1` : router.endpoint;
}
