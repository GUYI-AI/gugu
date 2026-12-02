import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

type GateDeps = {
  platform: string
  isSupported: () => boolean
  probe: () => Promise<boolean>
  onUnavailable: (reason: string) => void
}

function setup(getuid?: () => number | undefined) {
  const env = { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/test/session-bus' }
  const process = { platform: 'linux', env, getuid }
  const Notification = { isSupported: vi.fn(() => true) }
  const resolveSessionBusPath = vi.fn<(_address: string, _uid: number) => string | null>(() => '/test/session-bus')
  const probeBusNameHasOwner = vi.fn(async () => true)
  const notificationLogger = { warn: vi.fn() }
  const createNotificationGate = vi.fn((_deps: GateDeps) => ({}))
  const globals = {
    process, Notification, resolveSessionBusPath, probeBusNameHasOwner, notificationLogger, createNotificationGate,
    NOTIFICATION_BUS_NAME: 'org.freedesktop.Notifications', PROBE_TIMEOUT_MS: 123,
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const entry = ts.createSourceFile('main.ts', source, ts.ScriptTarget.ESNext, true)
  const gateStatement = entry.statements.find(statement => ts.isVariableStatement(statement) &&
    statement.declarationList.declarations.some(declaration => ts.isIdentifier(declaration.name) &&
      declaration.name.text === 'notificationGate'))
  if (!gateStatement) throw new Error('Missing desktop notification availability wiring')
  const { outputText } = ts.transpileModule(gateStatement.getText(entry), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/app-notification-host.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const createDesktopNotificationGate = runInNewContext(`${helperJs}\nexports.createDesktopNotificationGate`, {
    exports: {}, require: () => globals, process,
  })
  runInNewContext(outputText, { notificationLogger, createDesktopNotificationGate })
  return { ...globals, deps: createNotificationGate.mock.calls[0][0] }
}

describe('desktop notification availability wiring', () => {
  it('passes the exact Linux service probe and leaves native support checks lazy', async () => {
    const f = setup(() => 1000)
    expect(f.deps.platform).toBe('linux')
    expect(f.probeBusNameHasOwner).not.toHaveBeenCalled()
    expect(f.Notification.isSupported).not.toHaveBeenCalled()
    await expect(f.deps.probe()).resolves.toBe(true)
    expect(f.resolveSessionBusPath).toHaveBeenCalledExactlyOnceWith(f.process.env.DBUS_SESSION_BUS_ADDRESS, 1000)
    expect(f.probeBusNameHasOwner).toHaveBeenCalledExactlyOnceWith({
      name: f.NOTIFICATION_BUS_NAME, socketPath: '/test/session-bus', uid: 1000, timeoutMs: f.PROBE_TIMEOUT_MS,
    })
    expect(f.deps.isSupported()).toBe(true)
    f.deps.onUnavailable('not running')
    expect(f.notificationLogger.warn).toHaveBeenCalledExactlyOnceWith({ reason: 'not running' },
      '[notification] 系统通知服务不可用,本次跳过: not running')
  })

  it('rejects missing identities and unresolved socket addresses before opening a connection', async () => {
    const missingUid = setup()
    await expect(missingUid.deps.probe()).rejects.toThrow('当前平台没有 uid')
    expect(missingUid.resolveSessionBusPath).not.toHaveBeenCalled()
    expect(missingUid.probeBusNameHasOwner).not.toHaveBeenCalled()
    const missingBus = setup(() => 1000)
    missingBus.resolveSessionBusPath.mockReturnValueOnce(null)
    await expect(missingBus.deps.probe()).rejects.toThrow('解析不出会话总线地址')
    expect(missingBus.probeBusNameHasOwner).not.toHaveBeenCalled()
  })
})
