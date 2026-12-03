// #6264
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { Script } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import {
  INSPECT_BEGIN,
  INSPECT_END,
  UNINSTALLED_MARK,
  UninstallRun,
  inspectScript,
  parseInspectOutput,
  prepareUninstallScript,
  runSshUninstall,
  toInspection,
  uninstallScript,
} from '../../../../apps/desktop/electron/server/ssh-uninstall'
import { verifiedUninstallProcessesScript } from '../../../../apps/desktop/electron/server/ssh-uninstall-processes'
import { createSshMachineStore, registerSshMachinesIpc } from '../../../../apps/desktop/electron/server/ssh-machines'
import { createServerUpdateStateWriter } from '../../../../apps/desktop/electron/server/server-updater'
import type { SpawnSsh } from '../../../../apps/desktop/electron/server/ssh-install/runner'
import { SERVER_SSH_MACHINES_CHANNELS, type ServerUninstallState } from '../../../../apps/desktop/shared/server-ssh-machines'
import { binLauncher, SERVER_LOGIN_FOR_UNINSTALL, SERVER_LOGIN_REVOKED, UNINSTALL_ARCHIVE_PENDING, UNINSTALL_ARCHIVE_RECEIPT } from '../../../../apps/desktop/electron/server/server-names'
import { migrateAccountLayout } from '../../../../apps/desktop/electron/server/server-boot.cjs'

const ME = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const SESSION = '33333333-3333-4333-8333-333333333333'
const SH = '/bin/sh'

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'gugu-uninstall-6264-'))
}

/** 在本机 sh 上照真实布局造一台「装过咕咕 server」的家目录,跑同一份远端脚本。 */
function fakeInstall(home: string): string {
  const serverHome = path.join(home, '.gugu-server')
  const version = path.join(serverHome, 'versions', '0.2.99')
  fs.mkdirSync(path.join(version, 'bin'), { recursive: true })
  fs.writeFileSync(path.join(version, 'version'), '0.2.99\n')
  fakeCli(serverHome)
  fs.symlinkSync('versions/0.2.99', path.join(serverHome, 'current'))
  for (const [id, email, signedIn] of [[ME, 'me@example.test', true], [OTHER, 'lab@example.test', false]] as const) {
    fs.mkdirSync(path.join(serverHome, 'accounts', id, 'data'), { recursive: true })
    fs.writeFileSync(path.join(serverHome, 'accounts', id, 'account.json'), `${JSON.stringify({ userId: id, email, addedAt: 'x' }, null, 2)}\n`)
    if (signedIn) fs.writeFileSync(path.join(serverHome, 'accounts', id, 'data', 'server-session.enc'), 'x')
  }
  fs.mkdirSync(path.join(home, '.local', 'bin'), { recursive: true })
  fs.symlinkSync(path.join(serverHome, 'current', 'bin', 'gugu-server'), path.join(home, '.local', 'bin', 'gugu-server'))
  fs.symlinkSync('/usr/bin/true', path.join(home, '.local', 'bin', 'node'))
  fs.mkdirSync(path.join(home, 'projects', 'app'), { recursive: true })
  return serverHome
}

function fakeCli(root: string, prefix = ''): void {
  fs.writeFileSync(path.join(root, 'versions/0.2.99/bin/gugu-server'), `#!/bin/sh
${prefix}
case "$1" in
  help) echo '  gugu-server revoke-login <owner> --session-id | --confirmed-session <id>' ;;
  revoke-login)
    if [ "$3" = --session-id ]; then
      echo '${SERVER_LOGIN_FOR_UNINSTALL}=${SESSION}'
    elif [ "$3" = --confirmed-session ] && [ "$4" = '${SESSION}' ]; then
      printf '%s\\n%s\\n' "$2" "$4" > "$GUGU_SERVER_HOME/${UNINSTALL_ARCHIVE_RECEIPT}"
      rm -f "$GUGU_SERVER_HOME/account/data/server-session.enc"
      echo '${SERVER_LOGIN_REVOKED}'
    else exit 1
    fi ;;
esac
`, { mode: 0o755 })
}

function useCurrentLayout(root: string): void {
  fs.renameSync(path.join(root, 'accounts', ME), path.join(root, 'account'))
}

function platformPath(home: string, platform: 'Darwin' | 'Linux'): string {
  const commands = path.join(home, 'commands')
  fs.mkdirSync(commands)
  fs.writeFileSync(path.join(commands, 'uname'), `#!/bin/sh\necho ${platform}\n`, { mode: 0o755 })
  return `${commands}:${process.env.PATH}`
}

// The shipped uninstall script still runs in a child and signals real test-owned processes.
function withAccountInspector(home: string, pid: number, lock: string): NodeJS.ProcessEnv {
  const preload = path.join(home, 'inspect-account.cjs')
  fs.writeFileSync(preload, `
const fs = require('node:fs'), cp = require('node:child_process');
const spawnSync = cp.spawnSync;
Object.defineProperty(process, 'platform', { value: 'darwin' });
cp.spawnSync = (command, args, options) => {
  if (command === '/usr/sbin/lsof' && args[3] === '${pid}') {
    const { dev, ino } = fs.statSync(${JSON.stringify(lock)}, { bigint: true });
    return { status: 0, stderr: '', stdout: 'p${pid}\\nf7\\naw\\ntREG\\nD0x' + dev.toString(16) + '\\ni' + ino + '\\n' };
  }
  if (command === '/bin/ps' && args[4] === '${pid}') {
    return { status: 0, stdout: 'node test-owned-foreign-account', stderr: '' };
  }
  return spawnSync(command, args, options);
};
`)
  return { NODE_OPTIONS: `--require ${JSON.stringify(preload)}` }
}

/** Run the same script as the remote POSIX shell, with a test-owned home. */
const runSh = (home: string, script: string, commandPath = process.env.PATH, env?: NodeJS.ProcessEnv): string => {
  const file = path.join(home, '.script.sh')
  fs.writeFileSync(file, script)
  try {
    return execFileSync(SH, [file], { env: { ...process.env, ...env, PATH: commandPath, HOME: home, GUGU_SERVER_HOME: '' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  } finally {
    fs.rmSync(file, { force: true })
  }
}

function completeUninstall(home: string, env?: NodeJS.ProcessEnv): string {
  expect(runSh(home, prepareUninstallScript(ME), undefined, env)).toContain(`${SERVER_LOGIN_FOR_UNINSTALL}=${SESSION}`)
  return runSh(home, uninstallScript(ME, SESSION), undefined, env)
}

describe('#6264 从这台机器上卸载咕咕 server:远端脚本', () => {
  // Run the shipped verifier over the PID matrix without starting a shell and Node for every input.
  const verifier = new Script(verifiedUninstallProcessesScript().split(/__GUGU_VERIFIED_PROCESS_STOP__'?\n/)[1])
  it.each(['keeper', 'supervisor'].flatMap(kind => ['', '\n \t', 'broken', '0', '1e3', '2147483648'].map(text => [kind, text] as const)))('无效的控制进程 PID 会中止卸载并保留目录: %s %j', async (kind, text) => {
    const home = tmp()
    try {
      const data = path.join(home, 'data')
      fs.mkdirSync(data)
      const file = path.join(data, kind === 'keeper' ? 'keeper.pid' : 'server.lock')
      fs.writeFileSync(file, text)
      const child = { argv: [process.execPath, '-', home], platform: process.platform, kill: vi.fn(), exitCode: 0 }
      const error = vi.fn()
      await verifier.runInNewContext({ require: createRequire(import.meta.url), process: child, console: { error } })
      expect(child.exitCode).toBe(1)
      expect(error).toHaveBeenCalledWith(`Error: Cannot verify ${kind} PID: empty or invalid PID file ${file}`)
      expect(child.kill).not.toHaveBeenCalled()
      expect(fs.readFileSync(file, 'utf8')).toBe(text)
      expect(fs.existsSync(path.join(data, 'stopped'))).toBe(false)
    } finally { fs.rmSync(home, { recursive: true, force: true }) }
  })

  it.each(['legacy', 'fixed'])('回收的 PID 属于另一份安装时保留那个进程及其锁,不委托旧版 stop: %s', async layout => {
    const home = tmp(), other = tmp()
    const foreign = spawn(process.execPath, ['-e', `
      const fs = require('node:fs');
      const fd = fs.openSync(process.argv[1], 'wx'); fs.writeSync(fd, String(process.pid));
      process.stdout.write('ready'); process.stdin.resume(); process.stdin.on('end', () => process.exit(0));
    `, path.join(other, 'server.lock')], { stdio: ['pipe', 'pipe', 'pipe'] })
    const exited = once(foreign, 'exit')
    try {
      await once(foreign.stdout, 'data')
      const serverHome = fakeInstall(home)
      if (layout === 'fixed') useCurrentLayout(serverHome)
      else {
        fs.rmSync(path.join(serverHome, 'accounts', ME, 'data/server-session.enc'))
        fs.mkdirSync(path.join(serverHome, 'account'))
        fs.copyFileSync(path.join(serverHome, 'accounts', ME, 'account.json'), path.join(serverHome, 'account/account.json'))
      }
      const nodeDir = path.join(serverHome, 'current/node/bin')
      fs.mkdirSync(nodeDir, { recursive: true })
      fs.symlinkSync(process.execPath, path.join(nodeDir, 'node'))
      fs.writeFileSync(path.join(serverHome, layout === 'fixed' ? 'account' : `accounts/${ME}`, 'data/server.lock'), String(foreign.pid))
      fs.mkdirSync(path.join(serverHome, 'data'))
      fs.writeFileSync(path.join(serverHome, 'data/server.lock'), `${foreign.pid}\n`)
      fs.writeFileSync(path.join(serverHome, 'data/keeper.pid'), String(foreign.pid))
      const log = path.join(home, 'calls.log')
      fakeCli(serverHome, `echo "$*" >> '${log}'`)
      expect(completeUninstall(home, withAccountInspector(home, foreign.pid!, path.join(other, 'server.lock')))).toContain(UNINSTALLED_MARK)
      expect(foreign.exitCode).toBe(null)
      expect(fs.readFileSync(path.join(other, 'server.lock'), 'utf8')).toBe(String(foreign.pid))
      expect(fs.readFileSync(log, 'utf8').split('\n')).not.toContain('stop')
      expect(fs.existsSync(path.join(serverHome, 'versions'))).toBe(false)
    } finally {
      foreign.stdin.end()
      await exited
      fs.rmSync(home, { recursive: true, force: true })
      fs.rmSync(other, { recursive: true, force: true })
    }
  })

  it.each(['legacy', 'fixed'])('无法运行安装内的核验程序时拒绝删除安装和锁: %s', layout => {
    const home = tmp()
    try {
      const serverHome = fakeInstall(home)
      if (layout === 'fixed') useCurrentLayout(serverHome)
      else fs.rmSync(path.join(serverHome, 'accounts', ME, 'data/server-session.enc'))
      const file = path.join(serverHome, layout === 'fixed' ? 'account' : `accounts/${ME}`, 'data/server.lock')
      fs.writeFileSync(file, String(process.pid))
      expect(() => runSh(home, prepareUninstallScript(ME))).toThrow()
      expect(fs.readFileSync(file, 'utf8')).toBe(String(process.pid))
    } finally { fs.rmSync(home, { recursive: true, force: true }) }
  })

  it.each(['account', 'retired/u1'])('fails closed for an invalid lock in %s even without a legacy accounts directory', directory => {
    const home = tmp()
    try {
      const root = fakeInstall(home)
      fs.mkdirSync(path.dirname(path.join(root, directory)), { recursive: true })
      fs.renameSync(path.join(root, 'accounts', ME), path.join(root, directory))
      fs.rmSync(path.join(root, 'accounts'), { recursive: true })
      fs.rmSync(path.join(root, directory, 'data/server-session.enc'))
      const nodeDir = path.join(root, 'current/node/bin')
      fs.mkdirSync(nodeDir, { recursive: true })
      fs.symlinkSync(process.execPath, path.join(nodeDir, 'node'))
      const file = path.join(root, directory, 'data/server.lock')
      fs.writeFileSync(file, '')
      expect(() => runSh(home, prepareUninstallScript(ME))).toThrow('Cannot verify account lock ownership')
      expect(fs.readFileSync(file, 'utf8')).toBe('')
      expect(fs.existsSync(path.join(root, 'data/stopped'))).toBe(false)
    } finally { fs.rmSync(home, { recursive: true, force: true }) }
  })

  it.each([false, true])('stops a sessionless live owner while preparing and retains the unverified installation (migrate=%s)', async migrate => {
    const home = tmp(), root = fakeInstall(home), data = path.join(root, 'accounts', ME, 'data')
    const term = path.join(home, 'term-observed')
    fs.rmSync(path.join(data, 'server-session.enc'))
    const nodeDir = path.join(root, 'current/node/bin'), tmuxDir = path.join(root, 'current/app/tmux-bundle')
    fs.mkdirSync(nodeDir, { recursive: true }); fs.symlinkSync(process.execPath, path.join(nodeDir, 'node'))
    fs.mkdirSync(tmuxDir, { recursive: true }); fs.writeFileSync(path.join(tmuxDir, 'tmux'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    const child = spawn(process.execPath, ['-e', `
      const fs = require('node:fs');
      const fd = fs.openSync(process.argv[1], 'wx'); fs.writeSync(fd, String(process.pid));
      process.on('SIGTERM', () => { fs.writeFileSync(process.argv[2], 'term'); process.exit(0); });
      process.stdin.resume(); process.stdin.on('end', () => process.exit(0)); process.stdout.write('ready');
    `, path.join(data, 'server.lock'), term], {
      env: { ...process.env, GUGU_HOME: path.join(home, 'owner-home'), GUGU_USER_DATA_DIR: path.join(home, 'owner-data') },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const exited = once(child, 'exit')
    try {
      await once(child.stdout, 'data')
      if (migrate) migrateAccountLayout(root)
      const current = migrate ? path.join(root, 'retired', ME, 'data') : data
      const lock = path.join(current, 'server.lock')
      expect(fs.readFileSync(lock, 'utf8')).toBe(String(child.pid))
      const shell = spawn(SH, [], {
        env: { ...process.env, ...withAccountInspector(home, child.pid!, lock), HOME: home, GUGU_SERVER_HOME: '', GUGU_HOME: path.join(home, 'uninstall-home'), GUGU_USER_DATA_DIR: path.join(home, 'uninstall-data') },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      let output = '', error = ''
      shell.stdout.on('data', value => { output += value }); shell.stderr.on('data', value => { error += value })
      const shellExit = once(shell, 'exit')
      shell.stdin.end(prepareUninstallScript(ME))
      expect((await shellExit)[0], error).toBe(1)
      expect(error).toContain('UNINSTALL_REVOKE_FAILED')
      expect(output).not.toContain(UNINSTALLED_MARK)
      expect(fs.readFileSync(term, 'utf8')).toBe('term')
      expect((await exited)[0]).toBe(0)
      expect(fs.existsSync(path.join(root, 'versions'))).toBe(true)
    } finally {
      child.stdin.end()
      await exited
      fs.rmSync(home, { recursive: true, force: true })
    }
  }, 15_000)

  it('reads the fixed account and retained history once, skipping rollback aliases', () => {
    const home = tmp()
    try {
      const root = fakeInstall(home)
      fs.renameSync(path.join(root, 'accounts', ME), path.join(root, 'account'))
      fs.symlinkSync('../account', path.join(root, 'accounts', ME))
      fs.mkdirSync(path.join(root, 'retired'))
      fs.renameSync(path.join(root, 'accounts', OTHER), path.join(root, 'retired', OTHER))
      const parsed = parseInspectOutput(runSh(home, inspectScript()))!
      expect(parsed.accounts).toHaveLength(2)
      expect(parsed.accounts.filter(account => account.userId === ME)).toEqual([{ userId: ME, email: 'me@example.test', signedIn: true }])
      expect(completeUninstall(home)).toContain(UNINSTALLED_MARK)
      expect(fs.existsSync(path.join(root, 'versions'))).toBe(false)
      expect(fs.existsSync(path.join(home, 'projects/app'))).toBe(true)
    } finally { fs.rmSync(home, { recursive: true, force: true }) }
  })
  it('看一眼:报出版本与每个账号(有没有登录态、邮箱)', () => {
    const home = tmp()
    try {
      fakeInstall(home)
      const parsed = parseInspectOutput(`motd noise\n${runSh(home, inspectScript())}`)
      expect(parsed?.installed).toBe(true)
      expect(parsed?.version).toBe('0.2.99')
      expect(parsed?.accounts).toEqual(expect.arrayContaining([
        { userId: ME, signedIn: true, email: 'me@example.test' },
        { userId: OTHER, signedIn: false, email: 'lab@example.test' },
      ]))
      expect(toInspection(parsed!, ME).accounts[0]).toEqual({ email: 'me@example.test', signedIn: true, you: true })
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })

  it('keeps the account database and install ID while removing the program and sign-in', () => {
    const home = tmp()
    try {
      const serverHome = fakeInstall(home)
      useCurrentLayout(serverHome)
      fs.writeFileSync(path.join(serverHome, 'install-id'), 'installation')
      fs.writeFileSync(path.join(serverHome, 'account/data/gugu4.db'), 'history')
      const out = completeUninstall(home)
      expect(out).toContain(UNINSTALLED_MARK)
      expect(fs.existsSync(path.join(serverHome, 'versions'))).toBe(false)
      expect(fs.existsSync(path.join(home, '.local', 'bin', 'gugu-server'))).toBe(false)
      // ~/.local/bin/node 指向别处 ⇒ 不是我们装的,留着
      expect(fs.lstatSync(path.join(home, '.local', 'bin', 'node')).isSymbolicLink()).toBe(true)
      expect(fs.existsSync(path.join(home, 'projects', 'app'))).toBe(true)
      expect(parseInspectOutput(runSh(home, inspectScript()))).toMatchObject({ installed: false, version: null })
      expect(fs.readFileSync(path.join(serverHome, 'install-id'), 'utf8')).toBe('installation')
      expect(fs.readFileSync(path.join(serverHome, 'account/data/gugu4.db'), 'utf8')).toBe('history')
      expect(fs.existsSync(path.join(serverHome, 'account/data/server-session.enc'))).toBe(false)
      expect(fs.readFileSync(path.join(serverHome, UNINSTALL_ARCHIVE_RECEIPT), 'utf8')).toBe(`${ME}\n${SESSION}\n`)
      expect(toInspection(parseInspectOutput(runSh(home, inspectScript()))!, ME)).toMatchObject({ installed: false, cleanupPending: true })
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })

  it('命令是 install.sh 写的那行启动脚本:钉着的正是这个目录才删,钉着别的目录的不碰', () => {
    const home = tmp()
    try {
      const serverHome = fakeInstall(home)
      useCurrentLayout(serverHome)
      const bin = path.join(home, '.local', 'bin', 'gugu-server')
      fs.rmSync(bin)
      fs.writeFileSync(bin, binLauncher(path.join(home, 'elsewhere')), { mode: 0o755 })
      expect(() => runSh(home, prepareUninstallScript(ME))).toThrow()
      expect(fs.existsSync(bin)).toBe(true)
      fs.mkdirSync(serverHome, { recursive: true })
      fs.writeFileSync(bin, binLauncher(serverHome), { mode: 0o755 })
      expect(completeUninstall(home)).toContain(UNINSTALLED_MARK)
      expect(fs.existsSync(bin)).toBe(false)
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })
})

describe('sign-out before removing the program', () => {
  it('unloads the launchd job before reading the session for desktop revocation', () => {
    const home = tmp()
    try {
      const root = fakeInstall(home)
      useCurrentLayout(root)
      const log = path.join(home, 'calls.log')
      fakeCli(root, `echo "$*" >> '${log}'`)
      const commandPath = platformPath(home, 'Darwin')
      expect(runSh(home, prepareUninstallScript(ME), commandPath)).toContain(`${SERVER_LOGIN_FOR_UNINSTALL}=${SESSION}`)
      expect(fs.readFileSync(log, 'utf8').trim().split('\n'))
        .toEqual(['service uninstall', `revoke-login ${ME} --session-id`])
      expect(fs.existsSync(path.join(root, 'account/data/server-session.enc'))).toBe(true)
      expect(runSh(home, uninstallScript(ME, SESSION), commandPath)).toContain(UNINSTALLED_MARK)
      expect(fs.readFileSync(log, 'utf8').split('\n').filter(line => line === 'service uninstall')).toHaveLength(1)
    } finally { fs.rmSync(home, { recursive: true, force: true }) }
  })

  it.each([['keeper', 'keeper.pid'], ['supervisor', 'server.lock']])('keeps the confirmed archive after launchd unload if %s cannot be verified', (kind, lockName) => {
    const home = tmp()
    try {
      const root = fakeInstall(home)
      useCurrentLayout(root)
      const commandPath = platformPath(home, 'Darwin')
      const job = path.join(home, 'loaded-job')
      fs.writeFileSync(job, '')
      fakeCli(root, `if [ "$*" = 'service uninstall' ]; then rm -f '${job}'; fi`)
      const node = path.join(root, 'current/node/bin')
      fs.mkdirSync(node, { recursive: true })
      fs.symlinkSync(process.execPath, path.join(node, 'node'))
      fs.mkdirSync(path.join(root, 'data'))
      const lock = path.join(root, 'data', lockName)
      fs.writeFileSync(lock, 'unverified')

      expect(() => runSh(home, prepareUninstallScript(ME), commandPath)).toThrow(`Cannot verify ${kind} PID`)
      expect(fs.existsSync(job)).toBe(false)
      expect(fs.readFileSync(path.join(root, UNINSTALL_ARCHIVE_RECEIPT), 'utf8')).toBe(`${ME}\n`)
      expect(toInspection(parseInspectOutput(runSh(home, inspectScript()))!, ME).archiveReady).toBe(true)
      expect(fs.existsSync(path.join(root, 'account/data/server-session.enc'))).toBe(true)

      fs.rmSync(lock)
      expect(runSh(home, prepareUninstallScript(ME, false), commandPath)).toContain(`${SERVER_LOGIN_FOR_UNINSTALL}=${SESSION}`)
    } finally { fs.rmSync(home, { recursive: true, force: true }) }
  })

  it('resumes after the SSH command ends between launchd unload and finalizing the receipt', () => {
    const home = tmp()
    try {
      const root = fakeInstall(home)
      useCurrentLayout(root)
      const commandPath = platformPath(home, 'Darwin')
      const job = path.join(home, 'loaded-job')
      fs.writeFileSync(job, '')
      fakeCli(root, `if [ "$*" = 'service uninstall' ] && [ -f '${job}' ]; then rm -f '${job}'; kill -HUP "$PPID"; fi`)

      expect(() => runSh(home, prepareUninstallScript(ME), commandPath)).toThrow()
      expect(fs.existsSync(job)).toBe(false)
      expect(fs.existsSync(path.join(root, UNINSTALL_ARCHIVE_RECEIPT))).toBe(false)
      expect(fs.readFileSync(path.join(root, UNINSTALL_ARCHIVE_PENDING), 'utf8')).toBe(`${ME}\n`)
      expect(toInspection(parseInspectOutput(runSh(home, inspectScript()))!, ME).archiveReady).toBe(true)

      expect(runSh(home, prepareUninstallScript(ME, false), commandPath)).toContain(`${SERVER_LOGIN_FOR_UNINSTALL}=${SESSION}`)
      expect(fs.existsSync(path.join(root, UNINSTALL_ARCHIVE_PENDING))).toBe(false)
      expect(runSh(home, uninstallScript(ME, SESSION), commandPath)).toContain(UNINSTALLED_MARK)
    } finally { fs.rmSync(home, { recursive: true, force: true }) }
  })

  it('cannot recreate an archive receipt on a retry after a new server startup cleared it', () => {
    const home = tmp()
    try {
      const root = fakeInstall(home)
      useCurrentLayout(root)
      const commandPath = platformPath(home, 'Linux')
      const log = path.join(home, 'calls.log')
      fakeCli(root, `echo "$*" >> '${log}'`)
      expect(() => runSh(home, prepareUninstallScript(ME, false), commandPath)).toThrow('UNINSTALL_REVOKE_FAILED')
      expect(fs.existsSync(log)).toBe(false)
      expect(toInspection(parseInspectOutput(runSh(home, inspectScript()))!, ME).archiveReady).toBe(false)
      expect(runSh(home, prepareUninstallScript(ME), commandPath)).toContain(`${SERVER_LOGIN_FOR_UNINSTALL}=${SESSION}`)
    } finally { fs.rmSync(home, { recursive: true, force: true }) }
  })

  it('does not uninstall when another account is signed in', () => {
    const home = tmp()
    try {
      const root = fakeInstall(home)
      useCurrentLayout(root)
      fs.writeFileSync(path.join(root, 'accounts', OTHER, 'data/server-session.enc'), 'another login')
      expect(() => runSh(home, prepareUninstallScript(ME))).toThrow('UNINSTALL_REVOKE_FAILED')
      expect(fs.existsSync(path.join(root, 'current/bin/gugu-server'))).toBe(true)
      expect(fs.existsSync(path.join(root, UNINSTALL_ARCHIVE_RECEIPT))).toBe(false)
    } finally { fs.rmSync(home, { recursive: true, force: true }) }
  })

  it('keeps the program and archive receipt on revocation failure, then uninstalls on retry', () => {
    const home = tmp()
    try {
      const root = fakeInstall(home)
      useCurrentLayout(root)
      const session = path.join(root, 'account/data/server-session.enc')
      const log = path.join(home, 'calls.log')
      fakeCli(root, `echo "$*" >> '${log}'; [ "$1" != revoke-login ] || exit 1`)
      expect(() => runSh(home, prepareUninstallScript(ME))).toThrow('UNINSTALL_REVOKE_FAILED')
      expect(fs.existsSync(path.join(root, 'current/bin/gugu-server'))).toBe(true)
      expect(fs.existsSync(session)).toBe(true)
      expect(fs.readFileSync(log, 'utf8').includes('service uninstall')).toBe(process.platform === 'darwin')
      expect(toInspection(parseInspectOutput(runSh(home, inspectScript()))!, ME).archiveReady).toBe(true)

      fakeCli(root, `echo "$*" >> '${log}'`)
      expect(completeUninstall(home)).toContain(UNINSTALLED_MARK)
      expect(fs.existsSync(session)).toBe(false)
      expect(fs.existsSync(path.join(root, 'current'))).toBe(false)
      expect(fs.readFileSync(log, 'utf8')).toContain('service uninstall')
    } finally { fs.rmSync(home, { recursive: true, force: true }) }
  })
})

describe('#6264 卸载的状态机', () => {
  const target = { destination: 'alice@box', display: 'alice@box' }
  const inspectOut = `${INSPECT_BEGIN}\ninstalled=1\nsupported=1\nversion=0.2.99\naccount=${ME} 1 me@example.test\naccount=${OTHER} 1 lab@example.test\n${INSPECT_END}\n`
  const inspected = { code: 0, stdout: inspectOut }
  const prepared = { code: 0, stdout: `${SERVER_LOGIN_FOR_UNINSTALL}=${SESSION}\n` }
  const removed = { code: 0, stdout: `${UNINSTALLED_MARK}\n` }
  type ChangeRegistration = Parameters<typeof runSshUninstall>[2]['changeRegistration']

  function harness(responses: Array<{ code: number; stdout?: string; stderr?: string }>, confirm: boolean,
    change: ChangeRegistration = async (action) => action === 'revoke' ? 'revoked' : 'removed') {
    const scripts: string[] = []
    const spawnSsh: SpawnSsh = async (_args, { stdin }) => {
      scripts.push(typeof stdin === 'string' ? stdin : stdin.file)
      const next = responses.shift() ?? { code: 0 }
      return { code: next.code, stdout: next.stdout ?? '', stderr: next.stderr ?? '' }
    }
    const states: ServerUninstallState[] = []
    const changeRegistration = vi.fn(change)
    const run = new UninstallRun('run-1', 'dev-1', 'alice@box', (s) => states.push(s))
    const done = runSshUninstall(target, run, {
      spawnSsh,
      controlPath: null,
      currentUserId: ME,
      waitForConfirm: async () => confirm,
      changeRegistration,
      signal: new AbortController().signal,
    })
    return { done, scripts, states, changeRegistration }
  }

  it.each(['revoked', 'already_absent'])('uninstalls after the confirmed revocation result %s', async (receipt) => {
    const { done, scripts, states, changeRegistration } = harness([inspected, prepared, removed], true,
      async (action) => action === 'revoke' ? receipt : 'removed')
    const final = await done
    expect(final.phase).toBe('done')
    expect(scripts).toHaveLength(3)
    expect(changeRegistration.mock.calls).toEqual([['revoke', SESSION], ['remove', SESSION]])
    expect(scripts[1]).toContain('--session-id')
    expect(scripts[2]).toContain('--confirmed-session')
    const confirmState = states.find((s) => s.phase === 'confirm')
    expect(confirmState?.inspection?.accounts.map((a) => [a.email, a.you])).toEqual([['me@example.test', true], ['lab@example.test', false]])
  })

  it('人不确认 ⇒ 什么都不删,结束在 cancelled', async () => {
    const { done, scripts } = harness([{ code: 0, stdout: inspectOut }], false)
    expect((await done).phase).toBe('cancelled')
    expect(scripts).toHaveLength(1)
  })

  it('stops after confirmation when the server lacks the required revocation support', async () => {
    const unsupported = { ...inspected, stdout: inspectOut.replace('supported=1\n', '') }
    const { done, scripts, states, changeRegistration } = harness([unsupported], true)

    expect(await done).toMatchObject({ phase: 'failed', failure: { reason: 'updateRequired' } })
    expect(states.map(state => state.phase)).toEqual(['confirm', 'failed'])
    expect(scripts).toHaveLength(1)
    expect(changeRegistration).not.toHaveBeenCalled()
  })

  it('requires a single prepared session before revoking the registration', async () => {
    const ambiguous = { ...prepared, stdout: `${prepared.stdout}${prepared.stdout}` }
    const { done, scripts, states, changeRegistration } = harness([inspected, ambiguous], true)

    expect(await done).toMatchObject({ phase: 'failed', failure: { reason: 'revokeFailed' } })
    expect(states.map(state => state.phase)).toEqual(['confirm', 'uninstalling', 'failed'])
    expect(scripts).toHaveLength(2)
    expect(changeRegistration).not.toHaveBeenCalled()
  })

  it('SSH 连不上 ⇒ failed,原因按 ssh 的报错归类;删不掉 ⇒ uninstallFailed', async () => {
    const refused = harness([{ code: 255, stderr: 'ssh: connect to host box port 22: Connection refused' }], true)
    expect((await refused.done).failure?.reason).toBe('connectionRefused')
    const stuck = harness([{ code: 0, stdout: inspectOut }, { code: 1, stderr: '卸载失败:删不掉 /home/alice/.gugu-server' }], true)
    const final = await stuck.done
    expect(final.phase).toBe('failed')
    expect(final.failure).toEqual({ reason: 'uninstallFailed', detail: '卸载失败:删不掉 /home/alice/.gugu-server' })
  })

  it('reports failure if uninstall loses the SSH connection or cannot verify revocation', async () => {
    const inspection = { code: 0, stdout: inspectOut }
    const lost = harness([inspection, { code: 255, stderr: 'ssh: Connection refused' }], true)
    expect(await lost.done).toMatchObject({ phase: 'failed', failure: { reason: 'connectionRefused' } })
    const interrupted = harness([inspection, { code: 255, stderr: '(node:9) ExperimentalWarning: SQLite is an experimental feature' }], true)
    expect(await interrupted.done).toMatchObject({ phase: 'failed', failure: { reason: 'sshInterrupted' } })
    const refused = harness([inspection, { code: 1, stderr: '__GUGU_UNINSTALL_REVOKE_FAILED__\n' }], true)
    expect(await refused.done).toMatchObject({ phase: 'failed', failure: { reason: 'revokeFailed' } })
  })

  it('reports a lost revocation reply and finishes after a retry confirms the session is gone', async () => {
    let alive = true
    const cloud: ChangeRegistration = async (action) => {
      if (action === 'remove') return 'removed'
      if (!alive) return 'already_absent'
      alive = false
      throw new Error('Response lost after committing the revocation')
    }
    const first = harness([inspected, prepared], true, cloud)
    expect(await first.done).toMatchObject({ phase: 'failed', failure: { reason: 'revokeFailed' } })
    expect(first.scripts).toHaveLength(2)
    const retry = harness([inspected, prepared, removed], true, cloud)
    expect(await retry.done).toMatchObject({ phase: 'done', registrationRetained: false })
  })

  it.each([
    'database unavailable', 'binding changed', 'only the refresh token was rejected',
  ])('leaves the installation in place when revocation fails: %s', async (error) => {
    const fixture = harness([inspected, prepared], true, async () => { throw new Error(error) })
    expect(await fixture.done).toMatchObject({ phase: 'failed', failure: { reason: 'revokeFailed' } })
    expect(fixture.scripts).toHaveLength(2)
    expect(fixture.changeRegistration.mock.calls).toEqual([['revoke', SESSION]])
  })

  it('keeps a replacement registration and its SSH details after the original installation is removed', async () => {
    const fixture = harness([inspected, prepared, removed], true, async action => action === 'revoke' ? 'revoked' : 'rebound')
    expect(await fixture.done).toMatchObject({ phase: 'done', registrationRetained: true })
    expect(fixture.changeRegistration.mock.calls).toEqual([['revoke', SESSION], ['remove', SESSION]])
  })

  it('retries a lost registration cleanup response using the receipt left by the local uninstall', async () => {
    const first = harness([inspected, prepared, removed], true, async action => {
      if (action === 'revoke') return 'revoked'
      throw new Error('Cleanup response lost')
    })
    expect(await first.done).toMatchObject({ phase: 'failed', failure: { reason: 'registrationFailed' } })
    const receipt = { code: 0, stdout: `${INSPECT_BEGIN}\nsupported=1\ncleanup_pending=1\narchived=${ME}\n${INSPECT_END}\n` }
    const retry = harness([receipt, prepared, removed], true, async () => 'already_absent')
    expect(await retry.done).toMatchObject({ phase: 'done', registrationRetained: false })
    expect(retry.changeRegistration.mock.calls).toEqual([['remove', SESSION]])
  })
})

describe('#6264 SSH 映射可以忘掉一台', () => {
  it('forget 删掉那一条并通知;没有这条返回 false', () => {
    const dir = tmp()
    try {
      const store = createSshMachineStore(path.join(dir, 'ssh-machines.json'))
      let changes = 0
      store.onChange(() => { changes += 1 })
      store.remember({ deviceId: 'dev-1', ownerUserId: ME, destination: 'alice@box', display: 'alice@box', addedAt: 'x' })
      expect(store.forget('dev-1')).toBe(true)
      expect(store.forget('dev-1')).toBe(false)
      expect(createSshMachineStore(path.join(dir, 'ssh-machines.json')).list()).toEqual([])
      expect(changes).toBe(2)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('#6264 渲染层的「忘掉这台」只认此刻登着的这个人装上的机器', () => {
  function forgetVia(userId: string | null) {
    const dir = tmp()
    const store = createSshMachineStore(path.join(dir, 'ssh-machines.json'))
    store.remember({ deviceId: 'mine', ownerUserId: ME, destination: 'me@box', display: 'me@box', addedAt: 'x' })
    store.remember({ deviceId: 'theirs', ownerUserId: OTHER, destination: 'lab@box', display: 'lab@box', addedAt: 'x' })
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    const ipcMain = { handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => { handlers.set(channel, fn) } }
    registerSshMachinesIpc({ ipcMain: ipcMain as never, getWindow: () => null, store, currentUserId: async () => userId })
    const forget = (deviceId: string) => Promise.resolve(handlers.get(SERVER_SSH_MACHINES_CHANNELS.forget)!({}, deviceId))
    const left = () => store.list().map((m) => m.deviceId).sort()
    return { forget, left, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) }
  }

  it('别人装的那台(换号前那个人的)删不掉,自己的照删', async () => {
    const { forget, left, cleanup } = forgetVia(ME)
    try {
      await expect(forget('theirs')).resolves.toBe(false)
      expect(left()).toEqual(['mine', 'theirs'])
      await expect(forget('mine')).resolves.toBe(true)
      expect(left()).toEqual(['theirs'])
    } finally {
      cleanup()
    }
  })

  it('没登录 ⇒ 谁的都不删', async () => {
    const { forget, left, cleanup } = forgetVia(null)
    try {
      await expect(forget('mine')).resolves.toBe(false)
      await expect(forget('theirs')).resolves.toBe(false)
      expect(left()).toEqual(['mine', 'theirs'])
    } finally {
      cleanup()
    }
  })
})

describe('#6264 server 升级状态写给账号进程看', () => {
  it('写到 data/server-update.json,clear 删掉', () => {
    const dir = tmp()
    try {
      const writer = createServerUpdateStateWriter(dir, () => 42)
      writer.set('ready', '0.3.0')
      expect(JSON.parse(fs.readFileSync(path.join(dir, 'data', 'server-update.json'), 'utf8'))).toEqual({ state: 'ready', version: '0.3.0', at: 42 })
      writer.clear()
      expect(fs.existsSync(path.join(dir, 'data', 'server-update.json'))).toBe(false)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
