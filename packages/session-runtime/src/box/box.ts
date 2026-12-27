import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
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
 * command it runs can write the plan's folders, read those plus the programs themselves, and reach the internet and
 * Gugu's own local services, but nothing else on this computer or its network. Those services hold the real model keys, so
 * no real key is inside. Whatever stops the box from starting fails the launch; it never runs without one instead.
 */
export interface BoxSystem {
  /** Folders at the top of the disk that programs need. All else there is the person's, a data disk too. */
  system: ReadonlySet<string>;
  /** Temp folders inside those. */
  temp: readonly string[];
  /** What programs need in the others. */
  needed: readonly string[];
  /** Of these paths, those this system can have a rule for. */
  ruled(paths: readonly string[]): readonly string[];
  /** A program that could not be found inside. */
  lostProgram(files: Iterable<string>): Promise<string | undefined>;
  /** The app a program is a part of. */
  bundle(file: string): string | undefined;
  /** Done outside before a box whose programs get these variables. */
  prepare(env: NodeJS.ProcessEnv): Promise<void>;
  /** srt's command, with what srt leaves open here closed. */
  closed(argv: readonly string[]): readonly string[];
  /** Variables set inside where the launch has none of its own. */
  defaults(plan: AgentSandboxPlan): Readonly<Record<string, string>>;
  whyRefused(): Promise<{ said: 'ubuntu' | 'denied'; command?: string }>;
}

const SYSTEMS: Partial<Record<NodeJS.Platform, BoxSystem>> = { linux, darwin: mac };
export const boxSupported = (): boolean => SYSTEMS[process.platform] !== undefined;
/** Root reads what file permissions keep from everyone else, all over the system folders the box leaves readable. */
export const asRoot = (): boolean => process.getuid?.() === 0;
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
        network: { allowedDomains: [], deniedDomains: [], deniedResolvedAddresses: NOT_INTERNET },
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
const privateFolders = async (home: string) => [...new Set([
  ...(await readdir('/')).filter((name) => !here().system.has(name)).map((name) => `/${name}`), ...here().temp, home, tmpdir(),
])];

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

/** Both the named path's folder (a version manager keeps `node` beside `codex`) and where it really lives. */
async function programFolders(files: readonly (string | undefined)[], home: string, words: Words): Promise<string[]> {
  const named = files.filter((file): file is string => !!file && isAbsolute(file));
  // Gugu's launcher is a script that runs the engine it installed elsewhere: that engine is the program.
  const programs = named.flatMap((file) => {
    const behind = resolvePosixNodeScriptEntry(file, diskWindowsShimReader);
    return behind ? [behind.entry, ...(behind.node ? [behind.node] : [])] : [file];
  });
  const file = await here().lostProgram(new Set([...named, ...programs]));
  if (file) throw failure(words.linkedFolder, { file });
  const real = await Promise.all(programs.map((file) => realpath(file)));
  const folders = [...[...named, ...programs].map((file) => dirname(file)), ...real.map((file) => programFolder(file, home))];
  // A program lying right in the home directory must not open all of it.
  return [...new Set(folders)].filter((folder) => !isWithin(home, folder));
}

/** What a project is worked on with. nvm, fnm, corepack and pyenv keep these in the home folder; the rest of it stays hidden. */
const TOOLS = ['node', 'npm', 'pnpm', 'yarn', 'bun', 'python3', 'git'];
async function toolFolders(path: string, home: string): Promise<string[]> {
  const found = existing(path.split(':').filter(isAbsolute).flatMap((folder) => TOOLS.map((tool) => join(folder, tool))));
  const folders = await Promise.all(found.map(async (tool) => [dirname(tool), programFolder(await realpath(tool), home)]));
  return [...new Set(folders.flat())].filter((folder) => !isWithin(home, folder));
}

/**
 * git's own settings inside: the person's are hidden with their home folder, so the name for a commit comes along; what keeps
 * their passwords stays out. `git config --global` writes them, so they are in the temp folder this start made.
 */
async function gitSettings(plan: AgentSandboxPlan): Promise<string> {
  const own = (key: string) => promisify(execFile)('git', ['-C', plan.write[0]!, 'config', key]).then(({ stdout }) => stdout.trim(), () => '');
  const [name, email] = await Promise.all([own('user.name'), own('user.email')]);
  const file = join(plan.tmp, 'gitconfig');
  await writeFile(file, `[credential]\nhelper =\n[user]\n${name && `name = ${JSON.stringify(name)}\n`}${email && `email = ${JSON.stringify(email)}\n`}`);
  return file;
}

const quote = (part: string) => `'${part.replaceAll("'", `'\\''`)}'`;

/** The command that runs this one inside. */
async function wrapped(srt: Srt, command: string, cwd: string, { write, read, keep, hide }: Pick<AgentSandboxPlan, 'write' | 'read' | 'keep' | 'hide'>, commandId?: string): Promise<readonly [string, ...string[]]> {
  // srt runs helpers of its own inside: from its package folder, and through sockets in the temp folder.
  const srtEntry = createRequire(import.meta.url).resolve('@anthropic-ai/sandbox-runtime');
  const srtOwn = [srtEntry.slice(0, srtEntry.lastIndexOf(`${sep}dist${sep}`)), srt.getLinuxHttpSocketPath(), srt.getLinuxSocksSocketPath()].filter((path): path is string => !!path);
  const { argv } = await srt.wrapWithSandboxArgv(command, undefined, { filesystem: {
    denyRead: [...await privateFolders(await realpath(homedir())), ...existing(hide)],
    allowRead: [...write, ...read, ...srtOwn, ...existing(here().needed)],
    allowWrite: [...write],
    denyWrite: [...here().ruled(keep)],
  } }, undefined, cwd, commandId ? { commandId } : undefined);
  const [program, ...args] = here().closed(argv);
  if (!program) throw new Error('srt returned no command');
  return [program, ...args];
}

/**
 * Makes `launcher`: a program that is this git, inside. What the project's settings have git run then runs inside too, and can
 * do there what the agent can (git-lfs writes in the repository), with the person's own git settings to read.
 */
export async function boxedGit(launcher: string, git: string, place: Pick<AgentSandboxPlan, 'write' | 'read' | 'keep'>, words: Words, load: SrtLoader = loadSrt): Promise<string> {
  const srt = await startSrt(load, words), home = homedir();
  await here().prepare(process.env);
  const settings = here().ruled([join(home, '.gitconfig'), join(home, '.config/git')]);
  const argv = await wrapped(srt, `eval "exec ${quote(git)} $GUGU_GIT_ARGS"`, home,
    { ...place, read: [...place.read, ...settings, ...await programFolders([git], home, words)], hide: [] });
  await writeFile(launcher, `#!/bin/bash
q="'" escaped="'\\''"
for one; do GUGU_GIT_ARGS+=" '\${one//$q/$escaped}'"; done
export GUGU_GIT_ARGS
exec ${argv.map(quote).join(' ')}
`, { mode: 0o700 });
  return launcher;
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

  const programs = await programFolders([spawn.command, spawn.args[0], spawn.executable], home, plan.failed);

  await here().prepare({ ...spawn.env, HOME: plan.write[1] });
  // Set inside, over what srt sets there. The home folder is the session's own: npm and others keep caches in it. srt's temp
  // folder is one for all sessions, and its NO_PROXY sends local addresses past the proxy, the only way to Gugu's ports.
  // Node and electron's installer use a proxy only when told to.
  const inside = [`HOME=${plan.write[1]}`, ...['TMPDIR', ...plan.tmpEnv].map((name) => `${name}=${plan.tmp}`), 'NO_PROXY=', 'no_proxy=', 'NODE_USE_ENV_PROXY=1', 'ELECTRON_GET_USE_PROXY=1',
    `GIT_CONFIG_GLOBAL=${await gitSettings(plan)}`,
    ...Object.entries(here().defaults(plan)).filter(([name]) => spawn.env[name] === undefined).map(([name, value]) => `${name}=${value}`)];
  const [command, ...args] = await wrapped(srt, ['exec', 'env', ...[...inside, spawn.command, ...spawn.args].map(quote)].join(' '), spawn.cwd,
    { ...plan, read: [...plan.read, ...programs, ...await toolFolders(spawn.env.PATH ?? '', home)] }, commandId);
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
