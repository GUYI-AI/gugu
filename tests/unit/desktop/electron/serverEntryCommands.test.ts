import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Module from 'node:module'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { REMOTE_PROTOCOL_VERSION } from '@gugu/core/cloud/serverMachineHealth'
import { parseStatusJson } from '../../../../apps/desktop/electron/server/server-status'
import { until } from '../../../support/awaitCondition'

const mocks = vi.hoisted(() => ({
  identity: { schema: 1, backendUrl: 'https://fixture.invalid', channel: 'beta' },
  prepareInstallation: vi.fn(),
  installService: vi.fn(),
  inspectAccountLayout: vi.fn(),
  readAccountRuntime: vi.fn(),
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

it.each([
  ['version', '4.0.0'],
  ['-v', '4.0.0'],
  ['protocol', String(REMOTE_PROTOCOL_VERSION)],
])('prints the local %s without preparing runtime installation', async (command, value) => {
  expect(await invoke(command)).toEqual({ code: 0, stdout: `${value}\n`, stderr: '' })
  expect(mocks.prepareInstallation).not.toHaveBeenCalled()
})

it.each(['absent.sock', undefined])('desktop resume leaves the installation alone with endpoint %s', async endpoint => {
  vi.stubEnv('GUGU_SERVER_HOME', path.join(home, 'unused'))
  vi.stubEnv('GUGU_SERVER_ACCOUNT', 'A')
  vi.stubEnv('GUGU_DEVICE_KIND', 'desktop')
  vi.stubEnv('GUGU_ACCOUNT_SOCKET', endpoint && path.join(home, endpoint))
  expect(await invoke('resume', '--account', 'B')).toMatchObject({ code: 5 })
  expect(mocks.prepareInstallation).not.toHaveBeenCalled()
  expect(fs.existsSync(path.join(home, 'unused'))).toBe(false)
})

it('reports an unknown command to stderr and exits 2', async () => {
  const result = await invoke('not-a-command')
  expect(result).toMatchObject({ code: 2, stdout: '', stderr: expect.stringContaining('not-a-command') })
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
    version: '4.0.0', installedVersion: '3.0.0', supervisorVersion: '2.1.0', migrationRequired: true,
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
  expect(mocks.prepareInstallation).toHaveBeenCalledExactlyOnceWith(home, mocks.identity, { updateOwner: undefined })
  expect(mocks.installService).toHaveBeenCalledTimes(1)
  expect(mocks.prepareInstallation.mock.invocationCallOrder[0]).toBeLessThan(mocks.installService.mock.invocationCallOrder[0])
})

it('reports the prepared installation for the controller without launching a candidate', async () => {
  const installation = { channel: 'beta', updateOwner: 'controller' }
  mocks.prepareInstallation.mockReturnValue(installation)

  const result = await invoke('prepare-install', '--update-owner', 'controller')

  expect(result).toEqual({ code: 0, stdout: `${JSON.stringify(installation)}\n`, stderr: '' })
  expect(mocks.prepareInstallation).toHaveBeenCalledExactlyOnceWith(home, mocks.identity, { updateOwner: 'controller', migrateFrom: undefined })
})
