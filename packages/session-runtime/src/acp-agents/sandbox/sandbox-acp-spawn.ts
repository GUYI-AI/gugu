import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from '@gugu/core/local/childProcess';
import { HarnessStartupError } from '@gugu/session-core/agents/plugins';
import { holdStandIns } from '@gugu/core/local/files/standIns';
import type { AgentSandboxPlan } from '@gugu/session-core/agents/agent-run-context';
import { diskWindowsShimReader, resolvePosixNodeScriptEntry } from '@gugu/session-core/exec';
import type { AgentHostAcpSpawn } from '@gugu/session-core/agents/plugins';
import type { Scope } from '@gugu/session-wire/util';

/**
 * @@@agent-sandbox - the one place an ACP launch is put inside srt (sandbox-runtime).
 *
 * No plan (the sandbox is off) returns the very spawn it was given and never loads srt. With one, the engine and every
 * command it runs can write the plan's folders, read those plus the programs themselves, and reach only Gugu's own
 * local ports. Those services hold the real model keys, so no real key is inside. Whatever stops the sandbox from
 * starting fails the launch; it never runs unsandboxed instead.
 */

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
        // Only local ports are ever allowed: none of them goes through the person's own proxy.
        network: { allowedDomains: [], deniedDomains: [], parentProxy: { noProxy: '127.0.0.1,localhost' } },
        filesystem: { denyRead: [], allowWrite: [], denyWrite: [] },
        allowPty: true,
      },
      // No prompt: an address that is not on this launch's list is refused.
      async () => false
    );
    await tryOnce(srt, words);
    return srt;
  })();
  ready.catch(() => { ready = undefined; });
  return ready;
}

/** Lets bwrap alone past Ubuntu's rule against user namespaces (on since 23.10), for good. Tried on Ubuntu 24.04. */
const ALLOW_BWRAP = String.raw`printf 'abi <abi/4.0>,\ninclude <tunables/global>\nprofile bwrap /usr/bin/bwrap flags=(unconfined) {\n  userns,\n}\n' | sudo tee /etc/apparmor.d/bwrap && sudo apparmor_parser -r /etc/apparmor.d/bwrap`;

/** A container, or a Linux that keeps programs from making their own sandbox, has all srt asks for and still cannot start one. */
async function tryOnce(srt: Srt, words: Words): Promise<void> {
  const { argv } = await srt.wrapWithSandboxArgv('true');
  try {
    await promisify(execFile)(argv[0]!, argv.slice(1));
  } catch (error) {
    console.warn('sandbox: a first try did not start', String((error as { stderr?: unknown }).stderr ?? error).trim());
    const ubuntu = await readFile('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', 'utf8').then((on) => on.trim() === '1', () => false);
    throw failure(ubuntu ? words.ubuntu : words.denied, { command: ALLOW_BWRAP }, error);
  } finally {
    srt.cleanupAfterCommand();
  }
}

/** What stays readable at the top of the disk: programs need it. All else there is the person's, a data disk too. */
const SYSTEM = new Set(process.platform === 'darwin'
  ? ['bin', 'sbin', 'usr', 'etc', 'opt', 'var', 'dev', 'nix', 'run', 'private', 'cores', 'System', 'Library', 'Applications', '.vol', '.file', '.nofollow', '.resolve']
  : ['bin', 'sbin', 'lib', 'lib32', 'lib64', 'libx32', 'usr', 'etc', 'opt', 'nix', 'snap', 'dev', 'proc', 'sys']);
/** Temp folders inside those, on macOS. */
const SHARED_TEMP = ['/private/tmp', '/private/var/tmp', '/private/var/folders'];
/** NixOS keeps its programs in the first; /etc/resolv.conf often points into the second. */
const SYSTEM_IN_RUN = ['/run/current-system', '/run/systemd/resolve'];

const existing = (paths: readonly string[]) => paths.filter((path) => existsSync(path));
const privateFolders = async (home: string) => [...new Set([
  ...(await readdir('/')).filter((name) => !SYSTEM.has(name)).map((name) => `/${name}`), ...existing(SHARED_TEMP), home, tmpdir(),
])];

const isWithin = (path: string, folder: string) => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

/** The folder a program loads its own files from: its app bundle, its node_modules, its package, or just its folder. */
function programFolder(file: string, home: string): string {
  // A macOS bundle, or one version of an engine Gugu installed: never the folder above, which holds the other engines.
  const whole = /^.*?\.app(?=\/)|^.*\/mise\/data\/installs\/[^/]+\/[^/]+(?=\/)/.exec(file)?.[0];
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
  // On Linux what is hidden is mounted over, links with it: a program named through a linked folder would not be found.
  for (const file of process.platform === 'linux' ? new Set([...named, ...programs]) : []) {
    const folder = await realpath(dirname(file));
    if (folder !== dirname(file) && !SYSTEM.has(file.split(sep)[1]!)) throw failure(words.linkedFolder, { file });
  }
  const real = await Promise.all(programs.map((file) => realpath(file)));
  const folders = [...[...named, ...programs].map((file) => dirname(file)), ...real.map((file) => programFolder(file, home))];
  // A program lying right in the home directory must not open all of it.
  return [...new Set(folders)].filter((folder) => !isWithin(home, folder));
}

/**
 * git's own settings inside. The person's are hidden with their home folder, so the name for a commit comes along; and
 * git may not try to delete the empty folders above, which `stash -u` and `clean -d` would, and fail.
 */
async function gitSettings(plan: AgentSandboxPlan, kept: readonly string[]): Promise<string> {
  const [project] = plan.write as [string];
  const own = (key: string) => promisify(execFile)('git', ['-C', project, 'config', key]).then(({ stdout }) => stdout.trim(), () => '');
  const [name, email] = await Promise.all([own('user.name'), own('user.email')]);
  const [file, ignored] = [join(plan.handed, 'gitconfig'), join(plan.handed, 'gitignore')];
  const empty = async (path: string) => !(await readdir(path).catch(() => [path])).length;
  const folders = await Promise.all(kept.filter((path) => isWithin(path, project)).map(async (path) => (await empty(path) ? `**/${relative(project, path)}/\n` : '')));
  await writeFile(ignored, folders.join(''));
  await writeFile(file, `[core]\nexcludesFile = ${JSON.stringify(ignored)}\n[user]\n${name && `name = ${JSON.stringify(name)}\n`}${email && `email = ${JSON.stringify(email)}\n`}`);
  return file;
}

const quote = (part: string) => `'${part.replaceAll("'", `'\\''`)}'`;

export async function sandboxAcpSpawn(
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

  // srt runs helpers of its own inside the sandbox: from its package folder, and through sockets in the temp folder.
  const srtEntry = createRequire(import.meta.url).resolve('@anthropic-ai/sandbox-runtime');
  const srtOwn = [srtEntry.slice(0, srtEntry.lastIndexOf(`${sep}dist${sep}`)), srt.getLinuxHttpSocketPath(), srt.getLinuxSocksSocketPath()]
    .filter((path): path is string => !!path);
  const programs = await programFolders([spawn.command, spawn.args[0], spawn.executable], home, plan.failed);

  // macOS refuses by path, there or not; Linux mounts, so what is missing gets a stand-in (`@@@stand-ins`) until the engine has exited.
  const { kept, release } = process.platform === 'linux' ? await holdStandIns(plan.standIns, plan.write[0]!, plan.keep) : { kept: plan.keep, release: async () => {} };
  const letGo = () => { void release().catch((error: unknown) => console.warn('sandbox: a stand-in was left in the project', error)); };
  try {
    // Set inside the sandbox, over what srt sets there: its own temp folder is one for all sessions, and its NO_PROXY
    // sends local addresses past the proxy, the only way to Gugu's ports.
    const inside = [...['TMPDIR', ...plan.tmpEnv].map((name) => `${name}=${plan.tmp}`), 'NO_PROXY=', 'no_proxy=',
      `GIT_CONFIG_GLOBAL=${await gitSettings(plan, kept)}`];
    const { argv } = await srt.wrapWithSandboxArgv(
      ['exec', 'env', ...[...inside, spawn.command, ...spawn.args].map(quote)].join(' '),
      undefined,
      {
        filesystem: {
          denyRead: [...await privateFolders(home), ...existing(plan.hide)],
          allowRead: [...plan.write, ...plan.read, ...programs, ...srtOwn, ...existing(SYSTEM_IN_RUN)],
          allowWrite: [...plan.write],
          denyWrite: [...kept],
        },
      },
      undefined,
      spawn.cwd,
      { commandId }
    );
    const [command, ...args] = argv;
    if (!command) throw new Error('srt returned no command');
    return {
      ...spawn,
      command,
      args,
      release: () => {
        spawn.release?.();
        srt.cleanupAfterCommand();
        letGo();
      },
    };
  } catch (error) {
    letGo();
    throw error;
  }
}
