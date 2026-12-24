import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtemp, realpath } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import type { AgentRunContext } from '@gugu/session-core/agents/agent-run-context';
import { agentSandboxProfile } from '@gugu/session-core/agents/sandbox/agent-sandbox-profiles';
import type { AgentHostAcpSpawn } from '@gugu/session-core/agents/plugins';
import type { Scope } from '@gugu/session-wire/util';

/**
 * @@@agent-sandbox - the one place an ACP launch is put inside srt (sandbox-runtime).
 *
 * Off (`runContext.sandbox` absent) returns the very spawn it was given: argv, env and cwd are the launch Gugu
 * always made, and srt is never loaded. On, the command is wrapped in srt with a policy built from the launch
 * itself: write only the project, Gugu's config root for this harness and a private temp dir; no reading the
 * rest of the home directory; network only to the model endpoints found in the env plus the harness's own
 * sites; credentials replaced by placeholders that the srt proxy swaps back on the way to those hosts.
 * Anything that stops the sandbox from starting fails this launch loudly; it never runs unsandboxed instead.
 */

type Srt = typeof import('@anthropic-ai/sandbox-runtime').SandboxManager;
export type SrtLoader = () => Promise<Srt>;

const loadSrt: SrtLoader = async () => (await import('@anthropic-ai/sandbox-runtime')).SandboxManager;

let ready: Promise<Srt> | undefined;

function startSrt(load: SrtLoader): Promise<Srt> {
  ready ??= (async () => {
    const srt = await load();
    if (!srt.isSupportedPlatform()) throw new SandboxUnavailableError('platform-unsupported');
    const missing = srt.checkDependencies();
    if (missing.errors.length) throw new SandboxUnavailableError('dependencies-missing', missing.errors.join('; '));
    await srt.initialize(
      {
        network: { allowedDomains: [], deniedDomains: [], tlsTerminate: {} },
        filesystem: { denyRead: [], allowWrite: [], denyWrite: [] },
      },
      // No prompt: a site that is not on this launch's list is refused.
      async () => false
    );
    return srt;
  })();
  ready.catch(() => { ready = undefined; });
  return ready;
}

export class SandboxUnavailableError extends Error {
  constructor(readonly code: 'platform-unsupported' | 'dependencies-missing' | 'harness-unsupported', detail?: string) {
    super(`Sandbox could not start (${code})${detail ? `: ${detail}` : ''}`);
    this.name = 'SandboxUnavailableError';
  }
}

const CREDENTIAL_NAME = /(?:API_KEY|AUTH_TOKEN|ACCESS_TOKEN|SECRET)$/;
const ENDPOINT_NAME = /(?:BASE_URL|_ENDPOINT|API_BASE)$/;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** The hosts this launch's env points the harness at; a loopback endpoint keeps its port. */
export function endpointHosts(env: Readonly<Record<string, string>>): { remote: string[]; loopback: string[] } {
  const remote = new Set<string>();
  const loopback = new Set<string>();
  for (const [name, value] of Object.entries(env)) {
    if (!ENDPOINT_NAME.test(name) || !/^https?:\/\//.test(value)) continue;
    const url = new URL(value);
    if (LOOPBACK.has(url.hostname)) loopback.add(`${url.hostname}:${url.port || (url.protocol === 'https:' ? '443' : '80')}`);
    else remote.add(url.hostname);
  }
  return { remote: [...remote], loopback: [...loopback] };
}

export function credentialNames(env: Readonly<Record<string, string>>): string[] {
  return Object.keys(env).filter((name) => CREDENTIAL_NAME.test(name) && env[name] !== '');
}

async function readableDir(path: string | undefined): Promise<string | undefined> {
  if (!path || !isAbsolute(path)) return undefined;
  return dirname(await realpath(path).catch(() => path));
}

export async function sandboxAcpSpawn(
  spawn: AgentHostAcpSpawn,
  launch: { providerId: string; runContext: AgentRunContext; scope: Scope },
  load: SrtLoader = loadSrt
): Promise<AgentHostAcpSpawn> {
  if (!launch.runContext.sandbox) return spawn;
  const profile = agentSandboxProfile(launch.providerId);
  if (!profile.supported) throw new SandboxUnavailableError('harness-unsupported', `${launch.providerId}: ${profile.reason}`);
  const srt = await startSrt(load);

  const home = homedir();
  const tmp = await mkdtemp(join(tmpdir(), 'gugu-sandbox-'));
  const configRoots = Object.values(launch.runContext.configRootEnv).filter(isAbsolute);
  const programs = (await Promise.all([spawn.command, ...spawn.args, launch.runContext.runtimeExecutable].map(readableDir)))
    .filter((dir): dir is string => !!dir);
  const { remote, loopback } = endpointHosts(spawn.env);
  const masked = credentialNames(spawn.env);

  // srt's own helpers (seccomp filter, apply-seccomp) run inside the sandbox from its package folder, which can sit
  // under the home directory (a per-user install of Gugu).
  const srtEntry = createRequire(import.meta.url).resolve('@anthropic-ai/sandbox-runtime');
  const srtRoot = srtEntry.slice(0, srtEntry.lastIndexOf('/dist/'));

  const commandId = randomBytes(16).toString('base64url');
  srt.registerCommandNetworkLists(commandId, { allowedDomains: [...profile.domains, ...remote, ...loopback] });
  launch.scope.add(() => srt.unregisterCommandNetworkLists(commandId));

  const quoted = [spawn.command, ...spawn.args].map((part) => `'${part.replaceAll("'", `'\\''`)}'`).join(' ');
  // srt reads a masked credential's real value from this process's env while it wraps; it is put there only for
  // that call and taken out again before any other launch can wrap.
  const wrapped = await withEnv(Object.fromEntries(masked.map((name) => [name, spawn.env[name]!])), () =>
    srt.wrapWithSandboxArgv(quoted, undefined, {
      filesystem: {
        denyRead: [home],
        allowRead: [spawn.cwd, ...configRoots, tmp, srtRoot, ...programs, ...(profile.homeRead ?? []).map((p) => join(home, p))],
        allowWrite: [spawn.cwd, ...configRoots, tmp, ...(profile.homeWrite ?? []).map((p) => join(home, p))],
        denyWrite: [],
      },
      credentials: { envVars: masked.map((name) => ({ name, mode: 'mask' as const, injectHosts: [...profile.domains, ...remote] })) },
    }, undefined, spawn.cwd, { commandId })
  );

  const [command, ...args] = wrapped.argv;
  if (!command) throw new SandboxUnavailableError('dependencies-missing', 'srt returned no command');
  const env: Record<string, string> = { ...spawn.env, ...(profile.env ?? {}), TMPDIR: tmp, CLAUDE_CODE_TMPDIR: tmp };
  // What srt added or changed (proxy, CA bundle); the launcher's own env stays out of the child.
  for (const [name, value] of Object.entries(wrapped.env)) {
    if (value !== undefined && process.env[name] !== value) env[name] = value;
  }
  // The real values never enter the sandbox: inside, the placeholders srt set take their place.
  for (const name of masked) delete env[name];
  // A loopback endpoint (Gugu's credit relay) is reached through the srt proxy, which allows its port.
  if (loopback.length) for (const name of ['NO_PROXY', 'no_proxy']) {
    if (env[name]) env[name] = env[name].split(',').filter((entry) => !LOOPBACK.has(entry.trim())).join(',');
  }
  return { ...spawn, command, args, env };
}

let envTurn: Promise<unknown> = Promise.resolve();

async function withEnv<T>(values: Record<string, string>, run: () => Promise<T>): Promise<T> {
  const turn = envTurn.then(async () => {
    const before = Object.fromEntries(Object.keys(values).map((name) => [name, process.env[name]]));
    Object.assign(process.env, values);
    try {
      return await run();
    } finally {
      for (const [name, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
  envTurn = turn.catch(() => undefined);
  return turn;
}
