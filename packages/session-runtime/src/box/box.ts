import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, sep } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from '@gugu/core/local/childProcess';
import { HarnessStartupError } from '@gugu/session-core/agents/plugins';
import type { AgentSandboxPlan } from '@gugu/session-core/agents/agent-run-context';
import { diskWindowsShimReader, resolvePosixNodeScriptEntry } from '@gugu/session-core/exec';
import type { AgentHostAcpSpawn } from '@gugu/session-core/agents/plugins';
import type { Scope } from '@gugu/session-wire/util';
import { linux } from './linux';
import { mac } from './mac';
import { NOT_INTERNET, onInternet } from './network';

/**
 * @@@box - the one place an engine is put inside srt (sandbox-runtime), and the one that knows how systems differ.
 *
 * No plan (the sandbox is off) returns the very spawn it was given and never loads srt. With one, the engine and every
 * command it runs can write the plan's folders (but for its `denyWrite`), read all but what the plan hides, reach the internet and Gugu's
 * own local services, and use local ports as srt's `allowLocalBinding` has it. Those services hold the real model keys, so
 * no real key is inside. Whatever stops the box from starting fails the launch; it never runs without one instead.
 */
export interface BoxSystem {
  /** Of these paths, those this system can have a rule for. */
  ruled(paths: readonly string[]): readonly string[];
  /** The app a program is a part of. */
  bundle(file: string): string | undefined;
  /** Done outside before a box whose programs get these variables. */
  prepare(env: NodeJS.ProcessEnv): Promise<void>;
  /** Variables of programs inside that are this system's alone. */
  env: readonly string[];
  whyRefused(): Promise<{ said: 'ubuntu' | 'denied'; command?: string }>;
}

const SYSTEMS: Partial<Record<NodeJS.Platform, BoxSystem>> = { linux, darwin: mac };
export const boxSupported = (): boolean => SYSTEMS[process.platform] !== undefined;
function here(): BoxSystem {
  const system = SYSTEMS[process.platform];
  if (!system) throw new Error(`No box on ${process.platform}`);
  return system;
}

type Srt = typeof import('@anthropic-ai/sandbox-runtime').SandboxManager;
export type SrtLoader = () => Promise<Srt>;

const loadSrt: SrtLoader = async () => (await import('@anthropic-ai/sandbox-runtime')).SandboxManager;

let ready: Promise<Srt> | undefined;

type Words = AgentSandboxPlan['failed'];
const failure = (text: string, values: Readonly<Record<string, string>>, cause?: unknown) => new HarnessStartupError(text.replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole), { cause });

function startSrt(load: SrtLoader, words: Words): Promise<Srt> {
  ready ??= (async () => {
    const srt = await load();
    const missing = srt.isSupportedPlatform() ? srt.checkDependencies().errors : [process.platform];
    if (missing.length) throw failure(words.missing, { missing: missing.join('; ') });
    await srt.initialize(
      {
        // Checked again as it connects: by then a name can have another address.
        network: { allowedDomains: [], deniedDomains: [], deniedResolvedAddresses: NOT_INTERNET, allowLocalBinding: true },
        filesystem: { denyRead: [], allowWrite: [], denyWrite: [] },
        allowPty: true,
      },
      // Asked for each place that is not one of Gugu's own services.
      async ({ host }) => await onInternet(host) || { allow: false, reason: 'Gugu\'s sandbox reaches the internet, but not this computer or its local network' }
    );
    await tryOnce(srt, words);
    return srt;
  })();
  ready.catch(() => { ready = undefined; });
  return ready;
}

/** A container, or a Linux that keeps programs from making their own sandbox, has all srt asks for and still cannot start one. */
async function tryOnce(srt: Srt, words: Words): Promise<void> {
  const { argv } = await srt.wrapWithSandboxArgv('true');
  try {
    await promisify(execFile)(argv[0]!, argv.slice(1));
  } catch (error) {
    console.warn('sandbox: a first try did not start', String((error as { stderr?: unknown }).stderr ?? error).trim());
    const { said, command = '' } = await here().whyRefused();
    throw failure(words[said], { command }, error);
  } finally {
    srt.cleanupAfterCommand();
  }
}

const existing = (paths: readonly string[]) => paths.filter((path) => existsSync(path));

const isWithin = (path: string, folder: string) => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

/** The folder a program loads its own files from: its app bundle, its node_modules, its package, or just its folder. */
function programFolder(file: string, home: string): string {
  // One version of an engine Gugu installed: never the folder above, which holds the other engines.
  const whole = here().bundle(file) ?? /^.*\/mise\/data\/installs\/[^/]+\/[^/]+(?=\/)/.exec(file)?.[0];
  if (whole) return whole;
  const modules = file.indexOf('/node_modules/');
  if (modules > 0) return file.slice(0, modules + '/node_modules'.length);
  for (let dir = dirname(file); !isWithin(home, dir); dir = dirname(dir)) {
    if (existsSync(join(dir, 'package.json'))) return dir;
  }
  return dirname(file);
}

/** Where the programs of a start lie, for those in a hidden folder: an engine Gugu installed lies in Gugu's. */
async function programFolders(files: readonly (string | undefined)[], home: string, hide: readonly string[]): Promise<string[]> {
  const named = files.filter((file): file is string => !!file && isAbsolute(file));
  // Gugu's launcher is a script that runs the engine it installed elsewhere: that engine is the program.
  const programs = named.flatMap((file) => {
    const behind = resolvePosixNodeScriptEntry(file, diskWindowsShimReader);
    return behind ? [behind.entry, ...(behind.node ? [behind.node] : [])] : [file];
  });
  const real = await Promise.all(programs.map((file) => realpath(file)));
  const folders = [...[...named, ...programs].map((file) => dirname(file)), ...real.map((file) => programFolder(file, home))];
  // A program lying right in a folder with hidden ones inside must not open them.
  return [...new Set(folders)].filter((folder) => !hide.some((hidden) => isWithin(hidden, folder)));
}

/** git inside reads the person's own settings, which HOME no longer names; `git config --global` writes the session's. */
async function gitSettings(tmp: string, home: string, configHome: string | undefined): Promise<string> {
  const file = join(tmp, 'gitconfig');
  const theirs = [join(configHome || join(home, '.config'), 'git/config'), join(home, '.gitconfig')];
  await writeFile(file, theirs.map((path) => `[include]\npath = ${JSON.stringify(path)}\n`).join(''));
  return file;
}

const quote = (part: string) => `'${part.replaceAll("'", `'\\''`)}'`;

/** The command that runs this one inside. */
async function wrapped(srt: Srt, command: string, cwd: string, { write, read, denyWrite, hide }: Pick<AgentSandboxPlan, 'write' | 'read' | 'denyWrite' | 'hide'>, commandId: string): Promise<readonly [string, ...string[]]> {
  // srt runs helpers of its own inside, from its package folder.
  const srtEntry = createRequire(import.meta.url).resolve('@anthropic-ai/sandbox-runtime');
  const srtOwn = srtEntry.slice(0, srtEntry.lastIndexOf(`${sep}dist${sep}`));
  const { argv } = await srt.wrapWithSandboxArgv(command, undefined, { filesystem: {
    denyRead: existing(hide),
    allowRead: [...write, ...read, srtOwn],
    allowWrite: [...write],
    denyWrite: [...here().ruled(denyWrite)],
  } }, undefined, cwd, { commandId });
  const [program, ...args] = argv;
  if (!program) throw new Error('srt returned no command');
  return [program, ...args];
}

export async function boxed(
  spawn: AgentHostAcpSpawn,
  plan: AgentSandboxPlan | undefined,
  scope: Scope,
  load: SrtLoader = loadSrt
): Promise<AgentHostAcpSpawn> {
  if (!plan) return spawn;
  scope.add(async () => { await Promise.all([plan.tmp, plan.handed].map((folder) => rm(folder, { recursive: true, force: true }))); });
  const srt = await startSrt(load, plan.failed);
  const home = await realpath(homedir());

  const commandId = randomBytes(16).toString('base64url');
  srt.registerCommandNetworkLists(commandId, { allowedDomains: [...plan.loopback] });
  scope.add(() => srt.unregisterCommandNetworkLists(commandId));

  const programs = await programFolders([spawn.command, spawn.args[0], spawn.executable], home, plan.hide);

  await here().prepare({ ...spawn.env, HOME: plan.write[1] });
  // Set inside, over what srt sets there. The home folder is the session's own: npm and others keep caches in it. srt's temp
  // folder is one for all sessions. Node and electron's installer use a proxy only when told to.
  const inside = [`HOME=${plan.write[1]}`, ...['TMPDIR', ...plan.tmpEnv].map((name) => `${name}=${plan.tmp}`), ...here().env, 'NODE_USE_ENV_PROXY=1', 'ELECTRON_GET_USE_PROXY=1',
    `GIT_CONFIG_GLOBAL=${await gitSettings(plan.tmp, home, spawn.env.XDG_CONFIG_HOME)}`];
  const [command, ...args] = await wrapped(srt, ['exec', 'env', ...[...inside, spawn.command, ...spawn.args].map(quote)].join(' '), spawn.cwd,
    { ...plan, read: [...plan.read, ...programs] }, commandId);
  return {
    ...spawn,
    command,
    args,
    release: () => {
      spawn.release?.();
      srt.cleanupAfterCommand();
    },
  };
}
