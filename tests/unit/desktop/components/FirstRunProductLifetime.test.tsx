// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clickElement, createNode, createReactHarness, waitForCondition } from '../../../support/testHarness'

vi.mock('@renderer/lib/agent-config/runtime-client', () => ({
  getAgentConfigRuntimeClient: async () => ({ scanAgentHomes: async () => ({ success: true, data: [] }) }),
}))
vi.mock('../../../../apps/desktop/src/platform', () => ({
  platform: { kind: 'electron', capabilities: { phoneAgentHost: false } },
}))
const io = vi.hoisted(() => ({
  firstRunDoneHere: vi.fn((_userId: string) => false),
  rememberFirstRunDone: vi.fn(),
  readFirstRunProgress: vi.fn(async () => ({
    stage: 'intro', occupation: { key: 'research' }, harness: ['codex'], terminalSeen: true,
    tour: { phase: 'features', index: 3 },
  })),
  finishFirstRun: vi.fn(async () => '2026-10-24T00:00:00Z'),
  writeOccupation: vi.fn(),
  writeFirstRunHarness: vi.fn(),
}))
vi.mock('../../../../apps/desktop/src/lib/firstRun', () => io)
vi.mock('../../../../apps/desktop/src/lib/auth', () => ({ authService: {} }))
// The terminal step's own content is not this file's subject: a stand-in drawn in the shared frame, as the real one is.
vi.mock('../../../../apps/desktop/src/components/firstRun/FirstRunTerminal', async () => {
  const { FirstRunFrame } = await import('../../../../apps/desktop/src/components/firstRun/FirstRunFrame')
  return {
    FirstRunTerminal: ({ onDone }: { onDone: () => void }) => createNode(FirstRunFrame, {
      step: 'terminal', title: 'Terminal', footerEnd: createNode('button', { 'data-testid': 'terminal-continue', onClick: onDone }, 'Continue'),
    }),
  }
})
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

describe('desktop product lifetime across the first-run tour', () => {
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

  // Progress saved by an older build on its 「认识咕咕」 page (stage `intro`, agents picked, terminal seen) resumes on the
  // next page that still exists: the tour choice, 4 / 4 (owner 11-12: no assistant step in the first run).
  it('keeps the same connected task mount from a saved older-build progress through the tour choice and reopening the tour', async () => {
    await harness.render(createNode(FirstRunGate, {
      user: { id: 'owner-1', email: 'owner@example.test', nickname: 'Owner' },
    }, createNode(EmdashSessionFrame)))
    await waitForCondition(() => sessionMount()?.textContent === 'Task page ready', 'embedded task page rendered')
    const mount = sessionMount()!
    const content = mount.firstElementChild
    expect(mount.isConnected).toBe(true)
    expect(content).not.toBeNull()
    // Desktop asks once whether to take the feature-bar tour (onboarding spec §4.1).
    await waitForCondition(() => !!document.querySelector('[data-testid="first-run-tour-choice"]'), 'tour choice shown')
    expect(document.querySelector('[data-testid="first-run-step-count"]')?.textContent).toBe('4 / 4')
    expect(document.querySelector('[data-testid^="assistant-intro-"]')).toBeNull()
    expect(io.finishFirstRun).not.toHaveBeenCalled()
    await clickElement(document.querySelector('[data-testid="first-run-tour-skip"]')!)
    await waitForCondition(() => !document.querySelector('[data-testid="first-run-tour-choice"]'), 'choice dismissed')

    expect(io.finishFirstRun).toHaveBeenCalledOnce()
    expect(sessionMount()).toBe(mount)
    expect(mount.isConnected).toBe(true)
    expect(mount.firstElementChild).toBe(content)
    expect(harness.container.querySelector('[data-testid="loading-indicator"]')).toBeNull()
    expect(entry.mounts).toBe(1)

    // Reopening from Help & tour crosses the same boundary in reverse and must preserve the root too.
    await act(async () => {
      window.dispatchEvent(new Event(UI_EVENTS.reopenProductTour))
    })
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

  // Both exits keep the product mounted and record completion without sample content.
  it.each(['first-run-tour-start', 'first-run-tour-skip'])('%s records first-run completion without enrolling sample content', async (choice) => {
    await harness.render(createNode(FirstRunGate, {
      user: { id: 'owner-1', email: 'owner@example.test', nickname: 'Owner' },
    }, createNode(EmdashSessionFrame)))
    await waitForCondition(() => !!document.querySelector('[data-testid="first-run-tour-choice"]'), 'tour choice shown')
    await clickElement(document.querySelector(`[data-testid="${choice}"]`)!)
    await waitForCondition(() => io.finishFirstRun.mock.calls.length === 1, 'finished')
  })

  // Every step is drawn in one frame (owner 12-05): the count, the title and the bottom row are the frame's, in the same
  // places on every page; a page only fills the middle and says what its buttons are.
  it('draws the terminal step and the tour choice in the same frame: count and title at its head, the buttons in its bottom row', async () => {
    io.readFirstRunProgress.mockResolvedValueOnce({
      stage: 'intro', occupation: { key: 'research' }, harness: ['codex'], terminalSeen: false,
      tour: { phase: 'features', index: 3 },
    })
    await harness.render(createNode(FirstRunGate, {
      user: { id: 'owner-1', email: 'owner@example.test', nickname: 'Owner' },
    }, createNode(EmdashSessionFrame)))
    const frame = () => document.querySelector<HTMLElement>('[data-testid="first-run-frame"]')!
    const shape = () => ({
      layout: frame().dataset.layout,
      head: [...frame().querySelectorAll('.first-run-head-text > *')].map((part) => part.className),
      parts: [...frame().querySelector('.first-run-column')!.children].map((part) => part.className),
      count: frame().querySelector('.first-run-head [data-testid="first-run-step-count"]')?.textContent,
    })
    await waitForCondition(() => !!document.querySelector('[data-testid="terminal-continue"]'), 'terminal step shown')
    const terminal = shape()
    expect(terminal).toEqual({ layout: 'window', head: ['first-run-step-count', 'ta-onb-title'], parts: ['first-run-head', 'first-run-body', 'first-run-foot'], count: '3 / 4' })
    expect(frame().querySelector('.first-run-foot-end [data-testid="terminal-continue"]')).not.toBeNull()

    await clickElement(document.querySelector('[data-testid="terminal-continue"]')!)
    await waitForCondition(() => !!document.querySelector('[data-testid="first-run-tour-choice"]'), 'tour choice shown')
    expect(document.querySelectorAll('[data-testid="first-run-frame"]')).toHaveLength(1)
    expect(shape()).toEqual({ ...terminal, head: ['first-run-step-count', 'ta-onb-title', 'ta-onb-sub'], count: '4 / 4' })
    expect(frame().querySelector('.ta-onb-title')?.textContent).toBe(i18n.t('firstRun.tourChoiceTitle', { ns: 'main' }))
    expect(frame().querySelector('.first-run-foot-start [data-testid="first-run-tour-back"]')).not.toBeNull()
    expect([...frame().querySelectorAll('.first-run-foot-end [data-testid]')].map((button) => button.getAttribute('data-testid'))).toEqual(['first-run-tour-skip', 'first-run-tour-start'])
  })

  // No theme step (owner 12-05). The factory preference is still light; a new person ends on 「跟随系统」 as before, without
  // being asked: written once when the first run completes on a computer where no theme was ever chosen.
  it.each(['first-run-tour-start', 'first-run-tour-skip'])('%s leaves a computer that never chose a theme following the system, and one that chose alone', async (choice) => {
    localStorage.clear()
    writeThemePreference('light')
    expect(readStoredThemePackSlots()).toBeNull()
    await harness.render(createNode(FirstRunGate, {
      user: { id: 'owner-1', email: 'owner@example.test', nickname: 'Owner' },
    }, createNode(EmdashSessionFrame)))
    await waitForCondition(() => !!document.querySelector('[data-testid="first-run-tour-choice"]'), 'tour choice shown')
    expect(readThemePreference()).toBe('light')
    await clickElement(document.querySelector(`[data-testid="${choice}"]`)!)
    await waitForCondition(() => !document.querySelector('[data-testid="first-run-tour-choice"]'), 'choice dismissed')
    expect(readThemePreference()).toBe('system')
    expect(document.querySelector('[data-testid="first-run-theme"]')).toBeNull()
    harness.cleanup()

    chooseThemePack(DEFAULT_THEME_PACK_ID)
    writeThemePreference('dark')
    io.finishFirstRun.mockClear()
    harness = createReactHarness()
    await harness.render(createNode(FirstRunGate, {
      user: { id: 'owner-2', email: 'second@example.test', nickname: 'Second' },
    }, createNode(EmdashSessionFrame)))
    await waitForCondition(() => !!document.querySelector('[data-testid="first-run-tour-choice"]'), 'tour choice shown again')
    await clickElement(document.querySelector(`[data-testid="${choice}"]`)!)
    await waitForCondition(() => io.finishFirstRun.mock.calls.length === 1, 'finished again')
    expect(readThemePreference()).toBe('dark')
    localStorage.clear()
  })

  it('resumes an unseen terminal step before connecting the product', async () => {
    io.readFirstRunProgress.mockResolvedValueOnce({
      stage: 'intro', occupation: { key: 'research' }, harness: ['codex'], terminalSeen: false,
      tour: { phase: 'features', index: 3 },
    })
    await harness.render(createNode(FirstRunGate, {
      user: { id: 'owner-1', email: 'owner@example.test', nickname: 'Owner' },
    }, createNode(EmdashSessionFrame)))

    await waitForCondition(() => !!harness.container.querySelector('[data-testid="terminal-continue"]'), 'terminal step shown')
    expect(harness.container.querySelector('[data-testid="first-run-step-count"]')?.textContent).toBe('3 / 4')
    expect(entry.importSessionEntry).not.toHaveBeenCalled()
    expect(harness.container.querySelector('[data-testid="first-run-tour-choice"]')).toBeNull()

    await clickElement(harness.container.querySelector('[data-testid="terminal-continue"]')!)
    await waitForCondition(() => sessionMount()?.textContent === 'Task page ready', 'product connected under tour choice')
    expect(harness.container.querySelector('[data-testid="first-run-tour-choice"]')).not.toBeNull()
    expect(entry.mounts).toBe(1)
    expect(io.finishFirstRun).not.toHaveBeenCalled()
  })

  it('keeps the task page connected when going back from the tour choice to the terminal step', async () => {
    await harness.render(createNode(FirstRunGate, {
      user: { id: 'owner-1', email: 'owner@example.test', nickname: 'Owner' },
    }, createNode(EmdashSessionFrame)))
    await waitForCondition(() => sessionMount()?.textContent === 'Task page ready', 'embedded task page rendered')
    const mount = sessionMount()!
    const content = mount.firstElementChild
    await waitForCondition(() => !!document.querySelector('[data-testid="first-run-tour-back"]'), 'tour choice shown')
    await clickElement(document.querySelector('[data-testid="first-run-tour-back"]')!)
    expect(mount.isConnected).toBe(true)
    await clickElement(document.querySelector('[data-testid="terminal-continue"]')!)
    await waitForCondition(() => !!document.querySelector('[data-testid="first-run-tour-choice"]'), 'tour choice shown again')
    await clickElement(document.querySelector('[data-testid="first-run-tour-skip"]')!)
    expect(sessionMount()).toBe(mount)
    expect(mount.firstElementChild).toBe(content)
    expect(entry.mounts).toBe(1)
    expect(harness.container.querySelector('[data-testid="loading-indicator"]')).toBeNull()
  })

})
