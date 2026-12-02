import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import type * as embeddedBoot from '../../../../apps/desktop/electron/session/main/embedded-boot'

type Ports = Pick<typeof embeddedBoot,
  'setExtensionHostWindowChannel' | 'openEmdashLink' | 'emitSessionpageAgentEventForTest' |
  'emitSessionpageAgentEvent' | 'onSessionpageAuthorizationActivityChange' | 'setSessionpageLogFileOwner' |
  'startSessionpageSearchBackfill'> & {
    maybeStartDevWsHost(): Promise<unknown>
  }

const names: Array<keyof Ports> = [
  'setExtensionHostWindowChannel', 'openEmdashLink', 'emitSessionpageAgentEventForTest',
  'emitSessionpageAgentEvent', 'onSessionpageAuthorizationActivityChange', 'setSessionpageLogFileOwner',
  'startSessionpageSearchBackfill', 'maybeStartDevWsHost',
]
const directory = new URL('../../../../apps/desktop/electron/session/main/', import.meta.url)
const declarations = [
  'core/extensions/host-window-ports.ts',
  'core/agent-hooks/host-event-forwarders.ts',
  'core/integrations/host-authorization-activity.ts',
  'lib/host-log-owner.ts',
  'boot-optional-work.ts',
].flatMap(file => {
  const source = ts.createSourceFile(file, readFileSync(new URL(file, directory), 'utf8'), ts.ScriptTarget.ESNext, true)
  return source.statements.filter(statement =>
    ts.isFunctionDeclaration(statement) && names.some(name => name === statement.name?.text))
    .map(statement => statement.getText(source))
})
if (declarations.length !== names.length) throw new Error('Missing embedded host port declarations')
const { outputText } = ts.transpileModule(
  declarations.join('\n'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
)

function setup(isPackaged = false, env: Record<string, string> = {}) {
  const hostIpc = {}
  const unsubscribe = vi.fn()
  const globals = {
    app: { isPackaged },
    process: { env },
    log: { warn: vi.fn() },
    bindExtensionHostWindowChannel: vi.fn(),
    pushAppStateToAllSurfaces: vi.fn(),
    pushContextToAllSurfaces: vi.fn(),
    openLink: vi.fn(),
    agentHookService: { emitAgentEvent: vi.fn(), emitProviderLifecycleEvent: vi.fn() },
    integrationConnectionService: { onAuthorizationActivityChange: vi.fn(() => unsubscribe) },
    setLogFileOwner: vi.fn(() => '/logs/session.log'),
    indexSessionsInBackground: vi.fn(async () => {}),
    startSessionHostWsServer: vi.fn(async () => ({ hostIpc, url: 'ws://fixture' })),
  }
  const exports = {} as Ports
  runInNewContext(outputText, {
    ...globals, exports, require: (request: string) => {
      if (request !== './host-ws/server') throw new Error(`Unexpected module: ${request}`)
      return globals
    },
  })
  return { ...globals, ...exports, hostIpc, unsubscribe }
}

describe('embedded host optional work and ports', () => {
  it('binds the host window channel and both extension surface callbacks, including unbinding', () => {
    const fixture = setup()
    const channel = {} as NonNullable<Parameters<Ports['setExtensionHostWindowChannel']>[0]>
    const callbacks = {
      pushAppState: fixture.pushAppStateToAllSurfaces,
      pushContext: fixture.pushContextToAllSurfaces,
    }

    fixture.setExtensionHostWindowChannel(channel)
    fixture.setExtensionHostWindowChannel(null)

    expect(fixture.bindExtensionHostWindowChannel.mock.calls).toEqual([[channel, callbacks], [null, callbacks]])
  })

  it('passes the system URL and returns the extension opener outcome by identity', async () => {
    const fixture = setup()
    const outcome = { opened: false, reason: 'fixture' }
    fixture.openLink.mockResolvedValue(outcome)

    await expect(fixture.openEmdashLink('gugu://ext/fixture/tab')).resolves.toBe(outcome)
    expect(fixture.openLink).toHaveBeenCalledWith('gugu://ext/fixture/tab')
  })

  it('keeps test and provider events on their separate agent hook paths', () => {
    const fixture = setup()
    const testEvent = {} as Parameters<Ports['emitSessionpageAgentEventForTest']>[0]
    const providerEvent = {} as Parameters<Ports['emitSessionpageAgentEvent']>[0]

    fixture.emitSessionpageAgentEventForTest(testEvent)
    fixture.emitSessionpageAgentEvent(providerEvent)

    expect(fixture.agentHookService.emitAgentEvent.mock.calls).toEqual([[testEvent]])
    expect(fixture.agentHookService.emitProviderLifecycleEvent.mock.calls).toEqual([[providerEvent]])
  })

  it('keeps the authorization unsubscribe and forwards account removal to the file logger', () => {
    const fixture = setup()
    const listener = vi.fn()

    expect(fixture.onSessionpageAuthorizationActivityChange(listener)).toBe(fixture.unsubscribe)
    expect(fixture.integrationConnectionService.onAuthorizationActivityChange).toHaveBeenCalledWith(listener)
    expect(fixture.setSessionpageLogFileOwner('owner')).toBe('/logs/session.log')
    expect(fixture.setSessionpageLogFileOwner(null)).toBe('/logs/session.log')
    expect(fixture.setLogFileOwner.mock.calls).toEqual([['owner'], [null]])
  })

  it('starts the index on demand and logs background rejection', async () => {
    const fixture = setup()
    const logger = { error: vi.fn() } as Parameters<Ports['startSessionpageSearchBackfill']>[0]
    fixture.indexSessionsInBackground.mockRejectedValue(new Error('fixture'))

    expect(fixture.indexSessionsInBackground).not.toHaveBeenCalled()
    expect(fixture.startSessionpageSearchBackfill(logger)).toBeUndefined()
    expect(fixture.indexSessionsInBackground).toHaveBeenCalledWith(logger)
    await vi.waitFor(() => expect(logger.error)
      .toHaveBeenCalledWith({ error: 'Error: fixture' }, 'Session index failed'))
  })

  it('starts the development host only when unpackaged and explicitly enabled', async () => {
    const packaged = setup(true, { GUGU_TASK_HOST_WS: '1' })
    const disabled = setup(false, { GUGU_TASK_HOST_WS: '0' })
    await expect(packaged.maybeStartDevWsHost()).resolves.toBeNull()
    await expect(disabled.maybeStartDevWsHost()).resolves.toBeNull()
    expect(packaged.startSessionHostWsServer).not.toHaveBeenCalled()
    expect(disabled.startSessionHostWsServer).not.toHaveBeenCalled()

    const enabled = setup(false, {
      GUGU_TASK_HOST_WS: '1',
      GUGU_TASK_HOST_BIND: '127.0.0.1',
      GUGU_TASK_HOST_PORT: '9876',
      GUGU_TASK_HOST_TOKEN: 'fixture-token',
    })
    await expect(enabled.maybeStartDevWsHost()).resolves.toBe(enabled.hostIpc)
    expect(enabled.startSessionHostWsServer).toHaveBeenCalledWith({
      host: '127.0.0.1', port: 9876, token: 'fixture-token',
    })
    expect(enabled.log.warn).toHaveBeenCalledWith(
      '[task-web-host] dev-only WebSocket host is OPEN (GUGU_TASK_HOST_WS=1)', { url: 'ws://fixture' },
    )
  })
})
