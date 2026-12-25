import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from '@gugu/core/local/childProcess';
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

function startSrt(load: SrtLoader): Promise<Srt> {
  ready ??= (async () => {
    const srt = await load();
    const missing = srt.isSupportedPlatform() ? srt.checkDependencies().errors : [process.platform];
    if (missing.length) throw new Error(`沙盒没能启动，这台电脑缺少它要的东西：${missing.join('；')}`);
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
    await tryOnce(srt);
    return srt;
  })();
  ready.catch(() => { ready = undefined; });
  return ready;
}

/** Lets bwrap alone past Ubuntu's rule against user namespaces (on since 23.10), for good. Tried on Ubuntu 24.04. */
const ALLOW_BWRAP = String.raw`printf 'abi <abi/4.0>,\ninclude <tunables/global>\nprofile bwrap /usr/bin/bwrap flags=(unconfined) {\n  userns,\n}\n' | sudo tee /etc/apparmor.d/bwrap && sudo apparmor_parser -r /etc/apparmor.d/bwrap`;

/** A container, or a Linux that keeps programs from making their own sandbox, has all srt asks for and still cannot start one. */
async function tryOnce(srt: Srt): Promise<void> {
  const { argv } = await srt.wrapWithSandboxArgv('true');
  try {
    await promisify(execFile)(argv[0]!, argv.slice(1));
  } catch (error) {
    const said = String((error as { stderr?: unknown }).stderr ?? error).trim();
    const ubuntu = await readFile('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', 'utf8').then((on) => on.trim() === '1', () => false);
    throw new Error(ubuntu
      ? `沙盒没能启动：这台 Ubuntu 默认不让程序建立沙盒。请在终端里运行下面这条命令（要管理员密码），再重试。它只放行沙盒用的 bwrap，代价是别的程序也能借 bwrap 建立隔离环境。\n\n${ALLOW_BWRAP}\n\n如果这是容器，要由管理容器的人放开。（${said}）`
      : `沙盒没能启动：系统不让程序建立沙盒。这在容器里常见，要由管理容器的人放开。（${said}）`);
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
async function programFolders(files: readonly (string | undefined)[], home: string): Promise<string[]> {
  const named = files.filter((file): file is string => !!file && isAbsolute(file));
  // Gugu's launcher is a script that runs the engine it installed elsewhere: that engine is the program.
  const programs = named.flatMap((file) => {
    const behind = resolvePosixNodeScriptEntry(file, diskWindowsShimReader);
    return behind ? [behind.entry, ...(behind.node ? [behind.node] : [])] : [file];
  });
  // On Linux what is hidden is mounted over, links with it: a program named through a linked folder would not be found.
  for (const file of process.platform === 'linux' ? new Set([...named, ...programs]) : []) {
    const folder = await realpath(dirname(file));
    if (folder !== dirname(file) && !SYSTEM.has(file.split(sep)[1]!)) throw new Error(`沙盒里找不到引擎要用的程序 ${file}：它所在的文件夹是软链接。请把它装在普通文件夹里，或者在不开沙盒的会话里用。`);
  }
  const real = await Promise.all(programs.map((file) => realpath(file)));
  const folders = [...[...named, ...programs].map((file) => dirname(file)), ...real.map((file) => programFolder(file, home))];
  // A program lying right in the home directory must not open all of it.
  return [...new Set(folders)].filter((folder) => !isWithin(home, folder));
}

/**
 * @@@missing-kept-path - Linux needs something in the project to mount over a kept path that is not there. srt takes an
 * empty file, or an empty folder when asked for a path below it. A folder it must be: git does not see an empty one, while
 * the file is in the person's `git status` and stops every `git add` inside, where it is a device.
 */
// A redirect file kept inside a real `.git` (`.git/config`, `.git/commondir`, …) must block creation as /dev/null, so
// a missing one cannot be written; it must never become a folder git would read as part of its own `.git`. The whole
// `.git` of a sub-folder project (no repo of its own) is instead an empty folder: outside `git status` then walks up to
// the repo above it, rather than failing on an empty-file gitlink, while the agent still cannot write anything in it.
const insideGit = (path: string) => /[\\/]\.git[\\/].+/.test(path);
const mountable = (path: string) => (process.platform === 'linux' && !existsSync(path) && !insideGit(path) ? join(path, '-') : path);

/**
 * git's own settings inside. The person's are hidden with their home folder, so the name for a commit comes along; and
 * git may not try to delete the empty folders above, which `stash -u` and `clean -d` would, and fail.
 */
async function gitSettings(plan: AgentSandboxPlan): Promise<string> {
  const [project] = plan.write as [string];
  const own = (key: string) => promisify(execFile)('git', ['-C', project, 'config', key]).then(({ stdout }) => stdout.trim(), () => '');
  const [name, email] = await Promise.all([own('user.name'), own('user.email')]);
  const [file, ignored] = [join(plan.handed, 'gitconfig'), join(plan.handed, 'gitignore')];
  // Missing now, or an empty folder: another session's, or left by a Gugu that was killed.
  const empty = async (path: string) => !(await readdir(path).catch((error: NodeJS.ErrnoException) => (error.code === 'ENOENT' ? [] : [path]))).length;
  const folders = await Promise.all(plan.keep.filter((path) => isWithin(path, project)).map(async (path) => (await empty(path) ? `**/${relative(project, path)}/\n` : '')));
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
  // Only the per-launch temp folders go with the session. The seeded `.git/commondir` is not taken back while anything
  // runs: a second sandbox on the same project read-only-binds the same host file, and removing it would revoke that
  // bind in its namespace (Linux) and let its agent repoint git. It is swept only at the next Gugu start, when none run
  // (`clearSandboxLeftovers`); until then a `.git/commondir` of just `.` lingers, which git reads as its own default.
  scope.add(async () => { await Promise.all([plan.tmp, plan.handed].map((folder) => rm(folder, { recursive: true, force: true }))); });
  const srt = await startSrt(load);
  const home = await realpath(homedir());

  const commandId = randomBytes(16).toString('base64url');
  srt.registerCommandNetworkLists(commandId, { allowedDomains: [...plan.loopback] });
  scope.add(() => srt.unregisterCommandNetworkLists(commandId));

  // srt runs helpers of its own inside the sandbox: from its package folder, and through sockets in the temp folder.
  const srtEntry = createRequire(import.meta.url).resolve('@anthropic-ai/sandbox-runtime');
  const srtOwn = [srtEntry.slice(0, srtEntry.lastIndexOf(`${sep}dist${sep}`)), srt.getLinuxHttpSocketPath(), srt.getLinuxSocksSocketPath()]
    .filter((path): path is string => !!path);
  const programs = await programFolders([spawn.command, spawn.args[0], spawn.executable], home);

  // Set inside the sandbox, over what srt sets there: its own temp folder is one for all sessions, and its NO_PROXY
  // sends local addresses past the proxy, the only way to Gugu's ports.
  const inside = [...['TMPDIR', ...plan.tmpEnv].map((name) => `${name}=${plan.tmp}`), 'NO_PROXY=', 'no_proxy=',
    `GIT_CONFIG_GLOBAL=${await gitSettings(plan)}`];
  const { argv } = await srt.wrapWithSandboxArgv(
    ['exec', 'env', ...[...inside, spawn.command, ...spawn.args].map(quote)].join(' '),
    undefined,
    {
      filesystem: {
        denyRead: await privateFolders(home),
        allowRead: [...plan.write, ...plan.read, ...programs, ...srtOwn, ...existing(SYSTEM_IN_RUN)],
        allowWrite: [...plan.write],
        denyWrite: plan.keep.map((path) => (isWithin(path, plan.write[0]!) ? mountable(path) : path)),
      },
      credentials: { files: plan.hide.map((path) => ({ path, mode: 'deny' as const })) },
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
    // The empty folders of `@@@missing-kept-path` go once the engine has exited.
    release: () => {
      spawn.release?.();
      srt.cleanupAfterCommand();
    },
  };
}
