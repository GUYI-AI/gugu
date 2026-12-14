import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { currentDirectory, pointCurrent } from '../../../../apps/desktop/electron/server/server-boot.cjs'
import { packageCommand } from '../../../../apps/desktop/electron/server/server-account-versions'
import { platformKey } from '../../../../apps/desktop/electron/server/server-updater'
import { ptyAttachSocketPath } from '../../../../apps/desktop/electron/foundation/server/attach-protocol'
import { windowsLauncher } from '../../../../scripts/gugu-server/launcher.mjs'

import { killServerDescendantsSync } from '../../../../apps/desktop/electron/server/server-processes'
import { signalProcessDescendantsSync } from '@gugu/session-core/acp/node'

vi.mock('@gugu/session-core/acp/node', () => ({ signalProcessDescendantsSync: vi.fn() }))

it('terminates only registered worker roots on Windows, including during early shutdown', () => {
  vi.stubGlobal('process', { ...process, platform: 'win32' })
  try {
    killServerDescendantsSync([70001, 70002])
    expect(signalProcessDescendantsSync).toHaveBeenLastCalledWith([70001, 70002], 'SIGKILL')
    killServerDescendantsSync()
    expect(signalProcessDescendantsSync).toHaveBeenLastCalledWith([], 'SIGKILL')
  } finally {
    vi.unstubAllGlobals()
  }
})

const homes: string[] = []
function home() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'server with spaces-')))
  homes.push(root)
  return root
}
afterEach(() => {
  for (const root of homes.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

it('uses Windows distribution names only for supported native packages', () => {
  expect(platformKey('win32', 'x64')).toBe('windows-x64')
  expect(() => platformKey('win32', 'arm64')).toThrow('Unsupported')
  expect(platformKey('linux', 'arm64')).toBe('linux-arm64')
  expect(platformKey('darwin', 'x64')).toBe('darwin-x64')
})

it('switches and rolls back a Windows installation without replacing a junction', () => {
  const root = home()
  const versions = ['1.0.0', '1.1.0'].map(v => path.join(root, 'versions', v))
  for (const dir of versions) fs.mkdirSync(dir, { recursive: true })
  for (const dir of [versions[0], versions[1], versions[0]]) {
    pointCurrent(root, dir, 'win32')
    expect(fs.lstatSync(path.join(root, 'current')).isFile()).toBe(true)
    expect(currentDirectory(root, 'win32')).toBe(dir)
  }
  expect(() => pointCurrent(root, root, 'win32')).toThrow('outside')
  fs.writeFileSync(path.join(root, 'current'), '../outside')
  expect(() => currentDirectory(root, 'win32')).toThrow('Invalid')
})

it('starts the staged Node process directly for PID-bound account readiness', () => {
  const root = home()
  fs.writeFileSync(path.join(root, 'version'), '0.3.4\n')
  const binary = path.join(root, 'bin', 'gugu-server.cmd')
  const probe = packageCommand(binary, ['run-account', 'user'], { GUGU_TASK_HOST_VERSION: 'old' }, 'win32')
  expect(probe.executable).toBe(path.join(root, 'node', 'node.exe'))
  expect(probe.args).toEqual([path.join(root, 'app', 'dist-electron', 'server.js'), 'run-account', 'user'])
  expect(probe.env.GUGU_TASK_HOST_VERSION).toBe('0.3.4')
  expect(probe.env.GUGU_TASK_HOST_APP_PATH).toBe(path.join(root, 'app'))
  expect(windowsLauncher('0.3.4', 'beta')).toContain('server-boot.cjs"')
  expect(() => windowsLauncher('1&exit', 'stable')).toThrow()
})

it('maps each Windows account to its own case-insensitive attach pipe', () => {
  const pipe = (dir: string) => ptyAttachSocketPath(dir, 'win32')
  expect(pipe('C:\\Users\\User A')).toMatch(/^\\\\\.\\pipe\\gugu-pty-[a-f0-9]{64}$/)
  expect(pipe('C:\\Users\\User A')).toBe(pipe('c:/users/user a'))
  expect(pipe('C:\\Users\\User A')).not.toBe(pipe('C:\\Users\\User B'))
})

it.each(['stable', 'beta'])('routes only foreground restarts through the %s installation shim', channel => {
  const launcher = windowsLauncher('1.0.0', channel)
  const command = channel === 'stable' ? 'gugu-server' : 'gugu-server-beta'
  const shim = '"%GUGU_SERVER_HOME%\\bin\\' + command + '.cmd" run'
  expect(launcher.trim().endsWith(shim)).toBe(true)
  expect(launcher).toContain('if "%GUGU_SERVER_SUPERVISED%"=="windows-task" exit /b 75')
})

it.runIf(process.platform === 'win32')('hands exit 75 to the next version in the same foreground command', () => {
  const root = home()
  const app = path.join(root, 'old', 'app', 'dist-electron')
  fs.mkdirSync(app, { recursive: true })
  fs.mkdirSync(path.join(root, 'old', 'node'))
  fs.mkdirSync(path.join(root, 'old', 'bin'))
  fs.mkdirSync(path.join(root, 'bin'))
  fs.mkdirSync(path.join(root, 'data'))
  fs.copyFileSync(process.execPath, path.join(root, 'old', 'node', 'node.exe'))
  fs.writeFileSync(path.join(app, 'server-boot.cjs'), '')
  fs.writeFileSync(path.join(app, 'server.js'), 'process.exit(Number(process.env.TEST_EXIT))')
  fs.writeFileSync(path.join(root, 'old', 'bin', 'gugu-server.cmd'), windowsLauncher('1.0.0', 'beta'))
  fs.writeFileSync(path.join(root, 'bin', 'gugu-server-beta.cmd'), '@echo selected %1\r\n@exit /b 0\r\n')
  const run = (code: number, supervisor = '', action = 'run') => spawnSync('cmd.exe', ['/d', '/c', 'old\\bin\\gugu-server.cmd', action], {
    cwd: root, timeout: 10_000, encoding: 'utf8',
    env: { ...process.env, GUGU_SERVER_HOME: root, GUGU_SERVER_SUPERVISED: supervisor, TEST_EXIT: String(code) },
  })
  expect(run(75)).toMatchObject({ status: 0, stdout: 'selected run\r\n' })
  expect(run(75, 'windows-task')).toMatchObject({ status: 75, stdout: '' })
  expect(run(75, '', 'prepare-install')).toMatchObject({ status: 75, stdout: '' })
  expect(run(42)).toMatchObject({ status: 42, stdout: '' })
  expect(run(0)).toMatchObject({ status: 0, stdout: '' })
  fs.writeFileSync(path.join(root, 'data', 'stopped'), '')
  expect(run(75)).toMatchObject({ status: 0, stdout: '' })
})
