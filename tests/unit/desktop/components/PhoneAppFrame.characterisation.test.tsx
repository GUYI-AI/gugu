// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createReactHarness } from '../../../support/testHarness'
import type { hostAppFrame } from '@/components/appSlot/phoneAppHost'
import type { ChatContextValue } from '@/store/chatContext'
import type { AccountRevisionOperation } from '@gugu/core/shared/accountLog'
import type { AppOpenWithDetail } from '@shared/extensions/app-runtime-protocol'

const fixtures = vi.hoisted(() => ({
  host: vi.fn<typeof hostAppFrame>(),
  installed: 'enabled' as 'unknown' | 'disabled' | 'enabled' | 'withheld',
  version: '1',
  subscribe: vi.fn<ChatContextValue['subscribeAccountRevision']>(),
  onMachine: vi.fn<(deviceId: string, channel: string, deliver: (payload: unknown) => void) => () => void>(),
  stopMachine: vi.fn(),
  backLayer: vi.fn(),
}))

vi.mock('@/components/appSlot/phoneAppHost', () => ({ hostAppFrame: fixtures.host }))
vi.mock('@/components/appSlot/phoneApps', () => ({ phoneApps: { pageUrl: () => 'about:blank' } }))
vi.mock('@/components/session-watch/sessionpage-rpc', () => ({ onMachineChannel: fixtures.onMachine }))
vi.mock('@/components/ui/sheetStack', () => ({ useBackLayer: fixtures.backLayer }))
vi.mock('@renderer/features/apps/installed-apps', () => ({
  PHONE_HOST: 'phone',
  useInstalledApps: () => fixtures.installed === 'unknown' ? { state: 'unknown' } : {
    state: 'value',
    value: {
      isEnabled: () => fixtures.installed === 'enabled',
      withheld: () => (fixtures.installed === 'withheld' ? { label: 'Not offered', message: 'Sample is not offered here.' } : null),
      manifestFor: () => ({ version: fixtures.version, entry: 'index.html', contributes: { tabs: [{ name: 'main' }] } }),
    },
  },
}))
vi.mock('@/store/chatContext', async (original) => ({
  ...await original<typeof import('@/store/chatContext')>(),
  useChatStore: () => ({ subscribeAccountRevision: fixtures.subscribe }),
}))
vi.mock('@/store/theme', async (original) => ({
  ...await original<typeof import('@/store/theme')>(),
  useTheme: () => ({ theme: 'dark' }),
}))

const { announceRosterChanges } = await import('@/lib/rosterChanges')
const { PhoneAppFrame } = await import('@/components/appSlot/PhoneAppFrame')
const host = {
  pageId: 1,
  update: vi.fn(),
  filesChanged: vi.fn(async () => undefined),
  membersChanged: vi.fn(),
  revisionsSkipped: vi.fn(async () => undefined),
  programNotified: vi.fn(),
  command: vi.fn(),
  back: vi.fn(),
  dispose: vi.fn(),
}

let harness: ReturnType<typeof createReactHarness>
let onOpenWith: (detail: AppOpenWithDetail) => void
const render = (overrides: Partial<ComponentProps<typeof PhoneAppFrame>> = {}) => harness.render(
  <PhoneAppFrame
    kind="sample.main" tabId="tab" chatId="chat" itemId="item"
    testId="app-frame" missingTestId="app-missing" placeholder={<span data-testid="app-loading">Loading</span>}
    onOpenWith={onOpenWith} {...overrides}
  />,
)
const frame = () => harness.container.querySelector('[data-testid="app-frame"]')
const placeholder = () => harness.container.querySelector('[data-testid="app-loading"]')

beforeEach(() => {
  vi.clearAllMocks()
  fixtures.installed = 'enabled'
  fixtures.version = '1'
  fixtures.host.mockReturnValue(host)
  fixtures.subscribe.mockReturnValue(() => undefined)
  fixtures.onMachine.mockReturnValue(fixtures.stopMachine)
  onOpenWith = vi.fn()
  harness = createReactHarness()
})
afterEach(() => harness.cleanup())

it('shows loading for an unknown reading and the missing action for a disabled App', async () => {
  fixtures.installed = 'unknown'
  await render()
  expect(placeholder()).not.toBeNull()
  expect(frame()).toBeNull()
  expect(harness.container.querySelector('[data-testid="app-missing"]')).toBeNull()
  fixtures.installed = 'disabled'
  await render()
  expect(harness.container.querySelector('[data-testid="app-missing"]')).not.toBeNull()
  const goToApps = () => harness.container.querySelector('[data-testid="phone-app-missing-apps"]')
  expect(goToApps()).not.toBeNull()
  expect(placeholder()).toBeNull()
  expect(fixtures.host).not.toHaveBeenCalled()
  fixtures.installed = 'withheld'
  await render()
  expect(harness.container.querySelector('[data-testid="app-missing"]')?.textContent).toContain('Sample is not offered here.')
  expect(goToApps()).toBeNull()
})

it('waits for the first paint and recreates the frame on an App version change', async () => {
  const commandRef: NonNullable<ComponentProps<typeof PhoneAppFrame>['commandRef']> = { current: null }
  await render({ commandRef })
  const firstFrame = frame()
  expect(firstFrame).not.toBeNull()
  expect(placeholder()).not.toBeNull()
  expect(fixtures.host.mock.lastCall?.[1]).toMatchObject({ tabId: 'tab', itemId: 'item', chatId: 'chat', themeMode: 'dark' })
  await act(async () => fixtures.host.mock.lastCall?.[2].painted?.())
  expect(placeholder()).toBeNull()
  commandRef.current?.('copy')
  expect(host.command).toHaveBeenCalledExactlyOnceWith('copy')
  fixtures.version = '2'
  await render({ commandRef })
  expect(host.dispose).toHaveBeenCalledTimes(1)
  expect(frame()).not.toBe(firstFrame)
  expect(frame()?.getAttribute('data-app-version')).toBe('2')
  expect(placeholder()).not.toBeNull()
  await render({ commandRef: undefined })
  expect(commandRef.current).toBeNull()
})

it('uses the current conversation and the latest navigation callback without remounting', async () => {
  const back = vi.fn(async () => true)
  await render()
  await render({ chatId: 'current-chat', onNavigate: back })
  expect(fixtures.host).toHaveBeenCalledTimes(1)
  expect(host.update).toHaveBeenLastCalledWith(expect.objectContaining({ chatId: 'current-chat' }))
  const hooks = fixtures.host.mock.lastCall?.[2]
  if (!hooks) throw new Error('Missing frame hooks')
  await expect(hooks.navigate?.(-1)).resolves.toBe(true)
  expect(back).toHaveBeenCalledExactlyOnceWith(-1)
  const file: AppOpenWithDetail = {
    chatId: 'file-chat', itemId: 'file', name: 'example.txt', typedName: 'example.txt',
    file: { document: false, contentType: 'text/plain', size: 2, readOnly: false }, choice: { kind: 'none' },
  }
  hooks.openWith(file)
  expect(onOpenWith).toHaveBeenCalledWith({ ...file, askedIn: 'current-chat' })
})

it('forwards workspace changes and the current chat roster, and releases the program subscription', async () => {
  await render({ session: { id: 'session', deviceId: 'computer', deviceLabel: 'Computer' } })
  const report = (event: string, payloads: unknown[]) => {
    const receive = fixtures.subscribe.mock.calls.find(([name]) => name === event)?.[1]
    if (!receive) throw new Error(`Missing revision subscription: ${event}`)
    const operations: AccountRevisionOperation[] = payloads.map((payload, i) => ({ revision: String(i + 1), event, payload }))
    return receive(operations)
  }
  await report('workspace_changed', [{ chat_id: 'chat', entity_id: 'item' }])
  expect(host.filesChanged).toHaveBeenCalledWith([{ chatId: 'chat', itemIds: ['item'] }])
  announceRosterChanges('me', [{ chatId: 'elsewhere', memberId: 'wrong-chat', left: true }, { chatId: 'chat', memberId: 'member', left: true }])
  expect(host.membersChanged).toHaveBeenCalledExactlyOnceWith([{ chatId: 'chat', memberId: 'member', left: true }])
  await vi.waitFor(() => expect(fixtures.onMachine).toHaveBeenCalledTimes(1))
  const deliver = fixtures.onMachine.mock.lastCall?.[2]
  deliver?.({ extensionId: 'other', server: 'service', method: 'ready' })
  deliver?.({ extensionId: 'sample', server: 'service', method: 'ready', params: { count: 2 } })
  expect(host.programNotified).toHaveBeenCalledExactlyOnceWith({ server: 'service', method: 'ready', params: { count: 2 } })
  await render()
  expect(fixtures.stopMachine).toHaveBeenCalledTimes(1)
})
