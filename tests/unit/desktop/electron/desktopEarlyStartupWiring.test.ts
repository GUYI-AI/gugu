import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'

const entry = new URL('../../../../apps/desktop/electron/desktop-early-startup.ts', import.meta.url)
const source = ts.createSourceFile('desktop-early-startup.ts', readFileSync(entry, 'utf8'), ts.ScriptTarget.ESNext, true)

function stageCall(name: string, args = '') {
  const declaration = source.statements.find(statement =>
    ts.isFunctionDeclaration(statement) && statement.name?.text === name)
  if (!declaration) throw new Error(`Missing desktop startup stage: ${name}`)
  return ts.transpileModule(`${declaration.getText(source)}
${name}(${args})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText
}

const schemes = stageCall('installDesktopSchemePrivileges')
const logging = stageCall('initializeDesktopLogging')
const lock = stageCall('requestDesktopStartupLock', 'SERVER_MODE')
const childProcess = stageCall('installDesktopChildProcessLogging', 'processGoneLogger, () => isQuitting')

it('registers all three schemes in one call and keeps extension CORS opt-in out of scheme privileges', () => {
  const protocol = { registerSchemesAsPrivileged: vi.fn() }
  const preview = { scheme: 'fixture-preview' }
  runInNewContext(schemes, {
    exports: {}, protocol, EXTENSION_SCHEME: 'fixture-extension', previewSchemePrivilege: () => preview,
  })

  expect(protocol.registerSchemesAsPrivileged).toHaveBeenCalledExactlyOnceWith([
    {
      scheme: 'gugu-app',
      privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true },
    },
    {
      scheme: 'fixture-extension',
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
    },
    preview,
  ])
})

it.each([
  [false, undefined, 'debug', true],
  [true, undefined, 'info', false],
  [true, '1', 'info', true],
])('starts logging from the profile and installs the bridges (packaged %s, stdout setting %s)', (
  isPackaged, stdoutSetting, level, stdout,
) => {
  const trace: string[] = []
  const app = { isPackaged, getPath: vi.fn(() => '/profile') }
  const initLogging = vi.fn(() => trace.push('init'))
  const installConsoleBridge = vi.fn(() => trace.push('console'))
  const setCoreLoggerFactory = vi.fn((_factory: (scope: string) => unknown) => trace.push('core'))
  const createLogger = vi.fn()
  const logDir = runInNewContext(logging, {
    exports: {}, app, join, initLogging, installConsoleBridge, setCoreLoggerFactory, createLogger,
    process: { env: { GUGU_LOG_STDOUT: stdoutSetting } },
  })

  expect(app.getPath).toHaveBeenCalledExactlyOnceWith('userData')
  expect(logDir).toBe(join('/profile', 'logs'))
  expect(initLogging).toHaveBeenCalledExactlyOnceWith({ dir: logDir, level, stdout })
  expect(trace).toEqual(['init', 'console', 'core'])
  const [[factory]] = setCoreLoggerFactory.mock.calls
  factory('fixture')
  expect(createLogger).toHaveBeenCalledExactlyOnceWith('core/fixture')
})

it.each([
  [false, true],
  [false, false],
  [true, true],
  [true, false],
])('runs migrations only with the single-instance lock (lock %s, server %s)', (acquired, serverMode) => {
  const trace: string[] = []
  const app = {
    requestSingleInstanceLock: vi.fn(() => acquired),
    getPath: vi.fn(() => '/profile'),
    quit: vi.fn(() => trace.push('quit')),
  }
  const write = vi.fn(() => trace.push('stderr'))
  const runLegacyDesktopMigrations = vi.fn(() => trace.push('migrate'))

  expect(runInNewContext(lock, {
    exports: {}, app, SERVER_MODE: serverMode, process: { stderr: { write } }, runLegacyDesktopMigrations,
  })).toBe(acquired)
  expect(trace).toEqual(acquired ? ['migrate'] : serverMode ? ['stderr', 'quit'] : ['quit'])
  if (!acquired && serverMode) expect(write).toHaveBeenCalledExactlyOnceWith(
    '[server] 这个数据目录上已经有一个咕咕 server 在跑(/profile)\n',
  )
})

it('reports only abnormal child exits while running and keeps the detail fields', () => {
  const app = { on: vi.fn<(event: string, cb: (event: object, details: object) => void) => void>() }
  const processGoneLogger = { warn: vi.fn() }
  const globals = { exports: {}, app, processGoneLogger, isQuitting: false }
  runInNewContext(childProcess, globals)
  const [[event, gone]] = app.on.mock.calls
  const crash = { type: 'GPU', reason: 'crashed', exitCode: 1, name: 'fixture', serviceName: 'svc' }

  expect(event).toBe('child-process-gone')
  gone({}, { ...crash, reason: 'clean-exit' })
  gone({}, crash)
  globals.isQuitting = true
  gone({}, crash)

  expect(processGoneLogger.warn).toHaveBeenCalledExactlyOnceWith(crash, '子进程异常退出')
})
