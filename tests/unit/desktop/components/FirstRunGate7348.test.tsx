// @vitest-environment jsdom
// #7348 登录之后、主界面之前:新账号没有引导页,记下走完直接进;老账号直接进;读不到 / 记不上如实说 + 重试,❌ 当走完放行。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { i18n } from '@/i18n'
import { clickElement, createNode, createReactHarness, renderWithAppProviders, waitForCondition } from '../../../support/testHarness'
import { StartupMotionBoundary } from '../../../../apps/desktop/src/components/StartupMotionBoundary'
import { discardStartupMotion, startStartupMotion } from '../../../../apps/desktop/src/lib/startup-motion'
import { PageWait } from '../../../../apps/desktop/src/lib/loading/PageWait'

const io = vi.hoisted(() => ({
  firstRunDoneHere: vi.fn((_userId: string) => false),
  rememberFirstRunDone: vi.fn(),
  enterFirstRun: vi.fn(async (_userId: string) => ({ firstTime: false, newAccount: false })),
}))
vi.mock('../../../../apps/desktop/src/lib/firstRun', () => io)
const installer = vi.hoisted(() => ({ mounted: vi.fn() }))
vi.mock('../../../../apps/desktop/src/components/firstRun/AgentInstallHost', () => ({
  AgentInstallHost: () => {
    installer.mounted()
    return null
  },
}))

const { link } = await import('../../../../apps/desktop/src/lib/connection/link')
const { FirstRunGate } = await import('../../../../apps/desktop/src/components/firstRun/FirstRunGate')

const user = { id: 'u1', email: 'neo@example.com', nickname: 'neo' }
const byTestId = (root: ParentNode, id: string) => root.querySelector<HTMLElement>(`[data-testid="${id}"]`)

async function renderGate(overrides: Partial<typeof user & { identityPending: boolean }> = {}) {
  const harness = createReactHarness()
  const node = createNode(FirstRunGate, { user: { ...user, ...overrides } }, createNode('div', { 'data-testid': 'main-product' }))
  await renderWithAppProviders(harness, node, { auth: { ...user, ...overrides } })
  return harness
}

afterEach(() => {
  vi.clearAllMocks()
  sessionStorage.clear()
})

describe('first run gate (#7348)', () => {
  it('continues cold-start motion only through the initial read, then uses the ordinary loader on retry', async () => {
    const boot = document.createElement('div')
    boot.setAttribute('data-gugu-boot', '')
    boot.style.color = 'rgb(26, 28, 31)'
    boot.style.backgroundColor = 'white'
    document.body.append(boot)
    const frame = startStartupMotion()!.frame
    let fail!: (error: Error) => void
    let finish!: (value: { firstTime: boolean; newAccount: boolean }) => void
    io.enterFirstRun.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject }))
    io.enterFirstRun.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const harness = createReactHarness()
    try {
      await renderWithAppProviders(harness, createNode(StartupMotionBoundary, {},
        createNode(FirstRunGate, { user }, createNode('div', { 'data-testid': 'main-product' })),
        createNode(PageWait, {})), { auth: user })
      expect(document.querySelector('[data-gugu-boot] iframe')).toBe(frame)
      expect(byTestId(harness.container, 'loading-indicator')).toBeNull()
      await act(async () => { fail(new Error('progress temporarily unavailable')) })
      await waitForCondition(() => !!byTestId(harness.container, 'first-run-unreadable'), 'initial read failed honestly')
      await waitForCondition(() => !document.querySelector('[data-gugu-boot]'), 'startup ends at the first actionable screen')
      await clickElement(byTestId(harness.container, 'first-run-retry')!)
      expect(byTestId(harness.container, 'loading-indicator')).not.toBeNull()
      expect(document.querySelector('[data-gugu-boot]')).toBeNull()
      await act(async () => { finish({ firstTime: false, newAccount: false }) })
      await waitForCondition(() => !!byTestId(harness.container, 'main-product'), 'retry completes without another startup')
    } finally {
      harness.cleanup()
      discardStartupMotion()
    }
  })

  it('does not mount the desktop harness installer on web or phone', async () => {
    const harness = await renderGate()
    try {
      await waitForCondition(() => !!byTestId(harness.container, 'main-product'), 'phone-capable product rendered')
      expect(installer.mounted).not.toHaveBeenCalled()
    } finally {
      harness.cleanup()
    }
  })

  it.each([['a new account', true], ['a finished one', false]])('%s goes straight to the product, with no page in between', async (_name, firstTime) => {
    io.enterFirstRun.mockResolvedValueOnce({ firstTime, newAccount: firstTime })
    const harness = await renderGate()
    try {
      await waitForCondition(() => !!byTestId(harness.container, 'main-product'), 'product rendered')
      expect(byTestId(harness.container, 'first-run-frame')).toBeNull()
      expect(io.rememberFirstRunDone).toHaveBeenCalledWith('u1')
    } finally {
      harness.cleanup()
    }
  })

  it('a device that already read "finished" for this account lets it straight in without asking again (offline / slow network)', async () => {
    io.firstRunDoneHere.mockImplementation((userId: string) => userId === 'u1')
    const harness = await renderGate()
    try {
      expect(byTestId(harness.container, 'main-product')).not.toBeNull()
      expect(byTestId(harness.container, 'full-screen-loader')).toBeNull()
      expect(io.enterFirstRun).not.toHaveBeenCalled()
    } finally {
      harness.cleanup()
      io.firstRunDoneHere.mockImplementation(() => false)
    }
  })

  it('an entry that could not be read or recorded says so and retries; it is not remembered and does not let you through', async () => {
    io.enterFirstRun.mockRejectedValueOnce(new Error('permission denied for table users'))
    const harness = await renderGate()
    try {
      await waitForCondition(() => !!byTestId(harness.container, 'first-run-unreadable'), 'unreadable screen')
      expect(harness.container.textContent).toContain('permission denied for table users')
      expect(byTestId(harness.container, 'main-product')).toBeNull()
      expect(io.rememberFirstRunDone).not.toHaveBeenCalled()
      await clickElement(byTestId(harness.container, 'first-run-retry')!)
      await waitForCondition(() => !!byTestId(harness.container, 'main-product'), 'product after retry')
    } finally {
      harness.cleanup()
    }
  })

  it('opened with no network, it reads again by itself when the link is back, once', async () => {
    link.os(false)
    io.enterFirstRun.mockRejectedValueOnce(new Error('Failed to fetch'))
    const harness = await renderGate()
    try {
      await waitForCondition(() => !!byTestId(harness.container, 'first-run-unreadable'), 'said that it could not be read')
      await act(async () => { link.os(true) })
      await waitForCondition(() => !!byTestId(harness.container, 'main-product'), 'read again without a press')
      expect(io.enterFirstRun).toHaveBeenCalledTimes(2)
      await act(async () => { link.os(false); link.os(true) })
      expect(io.enterFirstRun).toHaveBeenCalledTimes(2)
    } finally {
      harness.cleanup()
      link.os(true)
    }
  })

  it('does not wait for the identity to finish hydrating (a hydration that never lands must not leave the gate spinning)', async () => {
    const harness = await renderGate({ identityPending: true, nickname: '' })
    try {
      await waitForCondition(() => !!byTestId(harness.container, 'main-product'), 'product rendered while identity is pending')
      expect(io.enterFirstRun).toHaveBeenCalledWith('u1')
    } finally {
      harness.cleanup()
    }
  })
})

it('says in Chinese why an agent is being installed separately', () => {
  expect(i18n.t('main:firstRun.installLocalOutdated', { command: 'codex', version: '1.1' })).toBe('本机 codex 1.1 版本过低，正在另行安装…')
  expect(i18n.t('main:firstRun.installLocalBroken', { command: 'claude' })).toBe('本机 claude 不可用，正在另行安装…')
})
