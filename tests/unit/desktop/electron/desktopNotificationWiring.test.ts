import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import type { AppNotification, ShowAppNotificationResult } from '../../../../apps/desktop/electron/app-notification-host'
import { MAIN_UI_EVENTS } from '../../../../apps/desktop/shared/main-ui-events'

const entry = new URL('../../../../apps/desktop/electron/notification-host-ports.ts', import.meta.url)
const source = ts.createSourceFile('notification-host-ports.ts', readFileSync(entry, 'utf8'), ts.ScriptTarget.ESNext, true)
const factory = source.statements.find(statement =>
  ts.isFunctionDeclaration(statement) && statement.name?.text === 'createDesktopNotificationPorts')
if (!factory) throw new Error('Missing desktop notification port factory')
const { outputText } = ts.transpileModule(factory.getText(source) + `
createDesktopNotificationPorts({
  getMainWindow: () => mainWindow, notificationGate, isTestMode: IS_TEST_MODE, notificationLogger, sendUiEvent,
}).showAppNotification`, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
})

function setup() {
  const outcome = { success: true, displayed: false }
  const trace: string[] = []
  const globals = {
    exports: {},
    notificationGate: {},
    IS_TEST_MODE: true,
    notificationLogger: {},
    MAIN_UI_EVENTS,
    mainWindow: undefined as { show(): void; focus(): void } | undefined,
    sendUiEvent: vi.fn(() => trace.push('event')),
    showAppNotificationWith: vi.fn(async (_params: unknown, _deps: {
      clickNotification(notification: AppNotification): void
    }) => outcome),
  }
  const showAppNotification: (params: unknown) => Promise<ShowAppNotificationResult> =
    runInNewContext(outputText, globals)
  return { globals, outcome, showAppNotification, trace }
}

const notice = (chatId: string | null): AppNotification => ({
  title: 'Test', body: 'Body', chatId, createdAt: '', displayed: true,
})

describe('desktop notification wiring', () => {
  it('passes the request, gate, test mode, and logger through and returns the host outcome', async () => {
    const fixture = setup()
    const params = { title: 'Hello' }
    const { notificationGate, notificationLogger, showAppNotificationWith } = fixture.globals

    await expect(fixture.showAppNotification(params)).resolves.toBe(fixture.outcome)
    expect(showAppNotificationWith).toHaveBeenCalledWith(params, {
      notificationGate, isTestMode: true, notificationLogger, clickNotification: expect.any(Function),
    })
  })

  it('shows and focuses the current window before sending the click and sends even without a window', async () => {
    const fixture = setup()
    const { globals, trace } = fixture
    globals.mainWindow = {
      show: () => {
        trace.push('show')
        globals.mainWindow = {
          show: vi.fn(),
          focus: () => trace.push('focus'),
        }
      },
      focus: vi.fn(),
    }

    await fixture.showAppNotification({})
    const deps = globals.showAppNotificationWith.mock.calls[0]![1]
    deps.clickNotification(notice('chat'))
    globals.mainWindow = undefined
    deps.clickNotification(notice(null))

    expect(trace).toEqual(['show', 'focus', 'event', 'event'])
    expect(globals.sendUiEvent.mock.calls).toEqual([
      [MAIN_UI_EVENTS.notificationClicked, { chatId: 'chat' }],
      [MAIN_UI_EVENTS.notificationClicked, { chatId: null }],
    ])
  })
})
