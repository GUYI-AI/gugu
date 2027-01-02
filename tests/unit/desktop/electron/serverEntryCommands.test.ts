import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Module from 'node:module'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { REMOTE_PROTOCOL_VERSION } from '@gugu/core/cloud/serverMachineHealth'
import { parseStatusJson } from '../../../../apps/desktop/electron/server/server-status'
import { deviceKind } from '../../../../apps/desktop/shared/device-kind'
import { until } from '../../../support/awaitCondition'

const mocks = vi.hoisted(() => ({
  identity: { schema: 1, backendUrl: 'https://fixture.invalid', channel: 'beta' },
  prepareInstallation: vi.fn(),
  installService: vi.fn(),
  inspectAccountLayout: vi.fn(),
  readAccountRuntime: vi.fn(),
  runServerLogin: vi.fn(),
}))

vi.mock('../../../../apps/desktop/electron/egress/install-node', () => ({ installNodeEgress: () => {} }))
vi.mock('@gugu/core/local/node-network.mjs', () => ({ configureNodeNetwork: () => {} }))
vi.mock('../../../../apps/desktop/electron/server/server-electron-shim', () => ({ default: {} }))
vi.mock('../../../../apps/desktop/electron/server/server-package-environment.mts', async original => ({
  ...await original<typeof import('../../../../apps/desktop/electron/server/server-package-environment.mts')>(),
  ownPackageIdentity: () => mocks.identity,
  assertRuntimeBackend: () => {},
  prepareInstallation: mocks.prepareInstallation,
}))
vi.mock('../../../../apps/desktop/electron/server/server-startup', async original => ({
  ...await original<typeof import('../../../../apps/desktop/electron/server/server-startup')>(),
  inspectAccountLayout: mocks.inspectAccountLayout,
}))
vi.mock('../../../../apps/desktop/electron/server/server-service', () => ({
  describeService: () => 'fixture service',
  readRunningServer: () => ({ pid: 100, version: '2.1.0' }),
  installService: mocks.installService,
  uninstallService: () => { throw new Error('Unexpected service uninstall') },
}))
vi.mock('../../../../apps/desktop/electron/server/server-login', () => ({ runServerLogin: mocks.runServerLogin }))
vi.mock('../../../../apps/desktop/electron/server/server-account-runtime', () => ({
  readAccountRuntime: mocks.readAccountRuntime,
  installedPackageVersion: () => '3.0.0',
}))

const argv = process.argv
const loader = Module as unknown as { _load: unknown }
const originalLoad = loader._load
let home: string

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'gugu-server-command-'))
  vi.stubEnv('GUGU_SERVER_HOME', home)
  vi.stubEnv('GUGU_HOME', path.join(home, 'gugu'))
  vi.stubEnv('GUGU_USER_DATA_DIR', path.join(home, 'user-data'))
  vi.stubEnv('GUGU_SERVER_MODE', undefined)
  vi.stubEnv('GUGU_CLOUD_COMPUTER', undefined)
  vi.stubEnv('GUGU_TIER', 'beta')
  vi.stubEnv('GUGU_TASK_HOST_VERSION', '4.0.0')
  vi.stubEnv('GUGU_DEVICE_KIND', undefined)
})

afterEach(() => {
  loader._load = originalLoad
  process.argv = argv
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  fs.rmSync(home, { recursive: true, force: true })
})

async function invoke(...args: string[]) {
  process.argv = ['node', 'server-entry.js', ...args]
  let stdout = '', stderr = ''
  vi.spyOn(process.stdout, 'write').mockImplementation(chunk => { stdout += String(chunk); return true })
  vi.spyOn(process.stderr, 'write').mockImplementation(chunk => { stderr += String(chunk); return true })
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
  await import('../../../../apps/desktop/electron/server-entry')
  await until('server CLI exits', () => exit.mock.calls.length > 0)
  expect(exit).toHaveBeenCalledTimes(1)
  return { code: exit.mock.calls[0][0], stdout, stderr }
}

// Only the launcher knows the version (scripts/gugu-server/launcher.mjs and every other start path set it): a run
// without it is a broken start, said as one, not a version called "(开发构建)".
it('fails a version request when its launcher did not say the version', async () => {
  vi.stubEnv('GUGU_TASK_HOST_VERSION', undefined)
  const { code, stdout, stderr } = await invoke('version')
  expect(code).toBe(1)
  expect(stdout).toBe('')
  expect(stderr).toContain('GUGU_TASK_HOST_VERSION is not set')
})

it.each([
  ['version', '4.0.0'],
  ['-v', '4.0.0'],
  ['protocol', String(REMOTE_PROTOCOL_VERSION)],
])('prints the local %s without preparing runtime installation', async (command, value) => {
  expect(await invoke(command)).toEqual({ code: 0, stdout: `${value}\n`, stderr: '' })
  expect(mocks.prepareInstallation).not.toHaveBeenCalled()
})

it('reports an unknown command to stderr with an exit code of its own', async () => {
  const result = await invoke('not-a-command')
  expect(result).toMatchObject({ code: 64, stdout: '', stderr: expect.stringContaining('not-a-command') })
  expect(mocks.prepareInstallation).not.toHaveBeenCalled()
})

it('reports the local, installed, supervisor and account versions independently', async () => {
  const account = { id: 'fixture', email: 'owner@example.test', dir: path.join(home, 'accounts', 'fixture'), signedIn: true }
  mocks.inspectAccountLayout.mockReturnValue([account])
  mocks.readAccountRuntime.mockReturnValue({ pid: 101, version: '2.0.0' })

  const result = await invoke('status', '--json')

  expect(result.code).toBe(0)
  expect(result.stdout).toContain('owner@example.test')
  expect(parseStatusJson(result.stdout)).toEqual({
    home, version: '4.0.0', installedVersion: '3.0.0', supervisorVersion: '2.1.0', migrationRequired: true,
    accounts: [{ userId: 'fixture', email: account.email, signedIn: true, running: true, version: '2.0.0', signedOut: null }],
  })
  expect(mocks.readAccountRuntime).toHaveBeenCalledExactlyOnceWith(path.join(account.dir, 'data'))
  expect(mocks.prepareInstallation).not.toHaveBeenCalled()
})

it('prepares an installation before the service command and propagates a failed install', async () => {
  mocks.installService.mockResolvedValue(false)

  const result = await invoke('service', 'install')
  expect(result.stderr).toBe('')
  expect(result.code).toBe(1)
  expect(mocks.prepareInstallation).toHaveBeenCalledExactlyOnceWith(home, mocks.identity, { updateOwner: undefined, takesServer: true })
  expect(mocks.installService).toHaveBeenCalledTimes(1)
  expect(mocks.prepareInstallation.mock.invocationCallOrder[0]).toBeLessThan(mocks.installService.mock.invocationCallOrder[0])
})

it.each([
  ['records', { url: 'https://own.example.test', anonKey: 'fixture' }],
  ['records no', undefined],
])('is on the server its installation %s, whatever the environment was left with', async (_, server) => {
  fs.writeFileSync(path.join(home, 'installation.json'), JSON.stringify({
    schema: 1, backendUrl: server?.url ?? 'https://built.example.test', channel: 'beta', updateOwner: 'server', server,
  }))
  vi.stubEnv('GUGU_OWN_SERVER', JSON.stringify({ url: 'https://left.example.test', anonKey: 'left' }))
  let used: string | undefined = 'not run'
  mocks.installService.mockImplementation(async () => { used = process.env.GUGU_OWN_SERVER; return true })

  await invoke('service', 'install')

  expect(used && JSON.parse(used)).toEqual(server)
})

it('writes the server the installer hands over, and is still on it after a restart with none', async () => {
  const actual = await vi.importActual<typeof import('../../../../apps/desktop/electron/server/server-package-environment.mts')>(
    '../../../../apps/desktop/electron/server/server-package-environment.mts')
  mocks.prepareInstallation.mockImplementation(actual.prepareInstallation)
  const server = { url: 'https://own.example.test', anonKey: 'fixture' }
  vi.stubEnv('GUGU_SERVER_BACKEND', server.url)
  vi.stubEnv('GUGU_OWN_SERVER', JSON.stringify(server))

  expect((await invoke('prepare-install')).code).toBe(0)

  expect(JSON.parse(fs.readFileSync(path.join(home, 'installation.json'), 'utf8')))
    .toMatchObject({ backendUrl: server.url, server })

  vi.resetModules()
  vi.stubEnv('GUGU_SERVER_BACKEND', undefined)
  vi.stubEnv('GUGU_OWN_SERVER', undefined)
  vi.mocked(process.exit).mockClear()
  let used: string | undefined
  mocks.installService.mockImplementation(async () => { used = process.env.GUGU_OWN_SERVER; return true })

  await invoke('service', 'install')

  expect(JSON.parse(used!)).toEqual(server)
})

it('reports the prepared installation for the controller without launching a candidate', async () => {
  const installation = { channel: 'beta', updateOwner: 'controller' }
  mocks.prepareInstallation.mockReturnValue(installation)

  const result = await invoke('prepare-install', '--update-owner', 'controller')

  expect(result).toEqual({ code: 0, stdout: `${JSON.stringify(installation)}\n`, stderr: '' })
  expect(mocks.prepareInstallation).toHaveBeenCalledExactlyOnceWith(home, mocks.identity, { updateOwner: 'controller', migrateFrom: undefined, wanted: undefined, takesServer: true })
})

// 0.3.26 on Linux: `gugu-server login` wrote its session through the account's data directory, which reads the device
// kind, and no entry had declared it ("This process's entry did not declare its device kind").
it('runs login as the server device without the launcher declaring it', async () => {
  mocks.runServerLogin.mockImplementation(async () => deviceKind() === 'server' ? 0 : 3)

  const result = await invoke('login')

  expect(result).toEqual({ code: 0, stdout: '', stderr: '' })
  expect(mocks.runServerLogin).toHaveBeenCalledTimes(1)
})

it('declares logout, which never loads main, as the server device', async () => {
  const result = await invoke('logout')

  expect(result.code).toBe(1)
  expect(deviceKind()).toBe('server')
})
