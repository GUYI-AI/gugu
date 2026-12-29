// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createNode, createReactHarness, waitForCondition } from '../../../support/testHarness'

vi.mock('@renderer/lib/agent-config/runtime-client', () => ({
  getAgentConfigRuntimeClient: async () => ({ scanAgentHomes: async () => ({ success: true, data: [] }) }),
}))
vi.mock('../../../../apps/desktop/src/platform', () => ({
  platform: { kind: 'electron', capabilities: { phoneAgentHost: false } },
}))
const io = vi.hoisted(() => ({
  firstRunDoneHere: vi.fn((_userId: string) => false),
  rememberFirstRunDone: vi.fn(),
  enterFirstRun: vi.fn(async (_userId: string) => ({ firstTime: true, newAccount: true })),
}))
vi.mock('../../../../apps/desktop/src/lib/firstRun', () => io)
vi.mock('../../../../apps/desktop/src/lib/productTour', async (original) => ({
  ...await original<Record<string, unknown>>(), saveProductTourState: vi.fn(async () => {}),
}))
vi.mock('../../../../apps/desktop/src/session/renderer/lib/ipc', () => {
  const rpc = { agents: { list: async () => [], listAgentInstallationStatus: async () => [] } }
  return { rpc, rpcOn: () => rpc, events: { on: () => () => {} }, onMachineEvent: () => () => {} }
})

// Native module imports evaluate once per document; the page itself mounts once per account product and stays mounted
// across the first-run steps (a second mount without an unmount would conceal a host remount).
const entry = vi.hoisted(() => ({ evaluated: false, mounts: 0, importSessionEntry: vi.fn() }))
vi.mock('../../../../apps/desktop/src/components/sessionpage/importSessionEntry', () => ({
  importSessionEntry: entry.importSessionEntry,
}))

import { FirstRunGate } from '../../../../apps/desktop/src/components/firstRun/FirstRunGate'
import { EmdashSessionFrame } from '../../../../apps/desktop/src/components/sessionpage/EmdashSessionFrame'
import { publishSidebarChatSignals } from '../../../../apps/desktop/src/lib/sidebarChatsBridge'
import { UI_EVENTS } from '../../../../apps/desktop/src/lib/uiEvents'
import { i18n } from '../../../../apps/desktop/src/i18n/runtime'
import { readThemePreference, writeThemePreference } from '../../../../apps/desktop/src/session/renderer/lib/theme/host-theme'
import { chooseThemePack, DEFAULT_THEME_PACK_ID, readStoredThemePackSlots } from '../../../../apps/desktop/src/session/renderer/lib/theme/theme-pack-store'

const sessionMount = () => (window as unknown as { __EMDASH_MOUNT__?: HTMLElement }).__EMDASH_MOUNT__

describe('desktop product lifetime across entry and the tour', () => {
  let harness: ReturnType<typeof createReactHarness>

  beforeEach(async () => {
    vi.clearAllMocks()
    entry.evaluated = false
    entry.mounts = 0
    entry.importSessionEntry.mockImplementation(async () => {
      let filled: HTMLElement | null = null
      ;(window as unknown as Record<string, unknown>).__EMDASH_SESSION_PAGE__ = {
        mountSessionPage: async () => {
          entry.mounts += 1
          if (entry.evaluated) return
          entry.evaluated = true
          const content = document.createElement('div')
          content.textContent = 'Task page ready'
          filled = sessionMount()!
          filled.appendChild(content)
        },
        unmountSessionPage: () => { filled?.replaceChildren(); entry.evaluated = false },
      }
    })
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true, status: 200,
      text: async () => '<script type="module" src="./assets/session-lifetime-test.js"></script>',
    })))
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })))
    await i18n.changeLanguage('en-US')
    harness = createReactHarness()
  })

  afterEach(() => {
    harness.cleanup()
    vi.unstubAllGlobals()
    delete (window as unknown as { __EMDASH_MOUNT__?: HTMLElement }).__EMDASH_MOUNT__
    delete (window as unknown as Record<string, unknown>).__EMDASH_SESSION_PAGE__
  })

  it('keeps the same connected task mount for a new account and through reopening the tour', async () => {
    await harness.render(createNode(FirstRunGate, {
      user: { id: 'owner-1', email: 'owner@example.test', nickname: 'Owner' },
    }, createNode(EmdashSessionFrame)))
    await waitForCondition(() => sessionMount()?.textContent === 'Task page ready', 'embedded task page rendered')
    const mount = sessionMount()!
    const content = mount.firstElementChild
    expect(mount.isConnected).toBe(true)
    expect(document.querySelector('[data-testid="first-run-frame"]')).toBeNull()
    await act(async () => { window.dispatchEvent(new Event(UI_EVENTS.reopenProductTour)) })
    expect(sessionMount()).toBe(mount)
    expect(mount.isConnected).toBe(true)
    expect(mount.firstElementChild).toBe(content)
    expect(entry.mounts).toBe(1)
  })
  it('settings Continue waits for the group list, then restarts at step 1 if the saved group is gone', async () => {
    io.firstRunDoneHere.mockReturnValueOnce(true)
    publishSidebarChatSignals({ listedGroups: null, latestGroup: null })
    const resizeObserver = class { observe() {} unobserve() {} disconnect() {} }
    vi.stubGlobal('ResizeObserver', resizeObserver)
    vi.stubGlobal('CSS', { escape: (value: string) => value })
    const plus = createNode('button', { 'data-testid': 'sidebar-create-menu', ref: (node: HTMLButtonElement | null) => {
      if (node) node.scrollIntoView = () => {}
    } }, '+')
    const bar = createNode('div', { 'data-region': 'left-sidebar' }, plus,
      createNode('div', { 'data-region': 'sidebar-scroll' }))
    const geometry = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 40, 100, 32))
    try {
      await harness.render(createNode(FirstRunGate, {
        user: { id: 'owner-1', email: 'owner@example.test', nickname: 'Owner' },
      }, bar))
      // The same request dispatched by the real Settings Help Continue row.
      await act(async () => window.dispatchEvent(new CustomEvent(UI_EVENTS.reopenProductTour, {
        detail: { mode: 'resume', step: 'task', chatId: '00000000-0000-4000-8000-00000000dead' },
      })))
      await act(async () => { await new Promise<void>((resolve) => requestAnimationFrame(() => resolve())) })
      expect(document.querySelector('[data-testid^="product-tour-step-"]')).toBeNull()
      await act(async () => publishSidebarChatSignals({ listedGroups: new Set(['00000000-0000-4000-8000-00000000beef']), latestGroup: '00000000-0000-4000-8000-00000000beef' }))
      await waitForCondition(() => !!document.querySelector('[data-testid="product-tour-step-menu"]'), 'step 1 shows after the saved group is confirmed absent')
    } finally { geometry.mockRestore(); publishSidebarChatSignals({ listedGroups: null, latestGroup: null }) }
  })

  // No theme step (owner 12-05). The factory preference is still light; a new person ends on 「跟随系统」 without being
  // asked: written once, on a computer where no theme was ever chosen.
  it('puts a new account on 「跟随系统」 only where no theme was ever chosen, and leaves a returning account alone', async () => {
    const enter = async (id: string) => {
      await harness.render(createNode(FirstRunGate, { user: { id, email: `${id}@example.test`, nickname: id } }, createNode(EmdashSessionFrame)))
      await waitForCondition(() => sessionMount()?.textContent === 'Task page ready', 'product')
      harness.cleanup()
      delete (window as unknown as { __EMDASH_MOUNT__?: HTMLElement }).__EMDASH_MOUNT__
      entry.evaluated = false
      harness = createReactHarness()
    }
    localStorage.clear()
    writeThemePreference('light')
    expect(readStoredThemePackSlots()).toBeNull()
    io.enterFirstRun.mockResolvedValueOnce({ firstTime: false, newAccount: false })
    await enter('returning')
    expect(readThemePreference()).toBe('light')
    await enter('new')
    expect(readThemePreference()).toBe('system')

    chooseThemePack(DEFAULT_THEME_PACK_ID)
    writeThemePreference('dark')
    await enter('chose')
    expect(readThemePreference()).toBe('dark')
    localStorage.clear()
  })
})
