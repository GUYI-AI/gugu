// @vitest-environment jsdom
// 「帮助改进咕咕」(owner 11-09 方案 B):登录页「继续」下面一行勾选,默认勾着;设置 → 通用里是同一个开关。
// 主进程读不到这个开关就整行不出现;没存上要如实说,开关不假装已经改了。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { clickElement, createNode, createReactHarness, renderWithAppProviders, waitForCondition } from '../../../support/testHarness'

const user = { id: 'u1', email: 'neo@example.com', nickname: 'neo' }
const byTestId = <T extends HTMLElement = HTMLElement>(root: ParentNode, id: string) => root.querySelector<T>(`[data-testid="${id}"]`)
const scope = 'a'.repeat(64)

// One main-process stand-in for the whole file; each test sets what it answers and announces a change.
const host = vi.hoisted(() => ({
  read: async (): Promise<unknown> => null,
  write: async (decision: string): Promise<unknown> => ({ eligible: true, context: 'a'.repeat(64), decision }),
  changed: () => {},
}))
const invoke = vi.fn(async (channel: string, decision?: string) => {
  if (channel === 'error-summary:consent-read') return host.read()
  if (channel === 'error-summary:consent-write') return host.write(decision!)
  throw new Error(`unexpected ${channel}`)
})
vi.stubGlobal('electronAPI', { invoke, eventOn: (_channel: string, listener: () => void) => { host.changed = listener }, eventSend: vi.fn() })
const consent = await import('../../../../apps/desktop/src/lib/diagnostics/errorSummaryConsent')
consent.installErrorSummaryConsent()
const { HelpImproveCheck, HelpImproveSettingGroup } = await import('../../../../apps/desktop/src/components/HelpImprove')

async function answer(read: () => Promise<unknown>) {
  host.read = read
  await act(async () => { host.changed(); await new Promise(resolve => setTimeout(resolve, 0)) })
}

beforeEach(async () => {
  host.write = async (decision: string) => ({ eligible: true, context: scope, decision })
  await answer(async () => ({ eligible: true, context: scope, decision: 'allowed' }))
  invoke.mockClear()
})
afterEach(() => { vi.clearAllMocks() })

describe('help improve Gugu on the sign-in page', () => {
  it('is checked by default, and unchecking it before signing in is recorded as nobody\'s choice yet', async () => {
    await answer(async () => ({ eligible: true, context: 'anonymous', decision: 'allowed' }))
    host.write = async (decision: string) => ({ eligible: true, context: 'anonymous', decision })
    const harness = createReactHarness()
    try {
      await renderWithAppProviders(harness, createNode(HelpImproveCheck, {}))
      await waitForCondition(() => !!byTestId(harness.container, 'login-help-improve'), 'help improve line rendered')
      const box = byTestId<HTMLInputElement>(harness.container, 'login-help-improve')!
      expect(box.checked).toBe(true)
      expect(box.closest('label')!.textContent).toBe('帮助改进咕咕，自动发送匿名错误摘要和与账号关联的使用步骤，不含对话和文件内容')
      await clickElement(box)
      await waitForCondition(() => !box.checked, 'unchecked after saving')
      expect(invoke).toHaveBeenCalledWith('error-summary:consent-write', 'denied', 'anonymous')
    } finally {
      harness.cleanup()
    }
  })

  it('does not appear where this device cannot record the choice', async () => {
    await answer(async () => { throw new Error('No handler registered') })
    const harness = createReactHarness()
    try {
      await renderWithAppProviders(harness, createNode(HelpImproveCheck, {}))
      expect(byTestId(harness.container, 'login-help-improve')).toBeNull()
    } finally {
      harness.cleanup()
    }
  })
})

describe('help improve Gugu in Settings → General', () => {
  it('shows the account choice and says so when turning it off was not saved', async () => {
    host.write = async () => { throw new Error('disk full') }
    const harness = createReactHarness()
    try {
      await renderWithAppProviders(harness, createNode(HelpImproveSettingGroup, {}), { auth: user })
      const group = byTestId(harness.container, 'settings-help-improve')!
      expect(group.textContent).toContain('帮助改进咕咕')
      expect(group.textContent).toContain('不含对话和文件内容')
      const toggle = group.querySelector<HTMLElement>('[role="switch"]')!
      expect(toggle.getAttribute('aria-checked')).toBe('true')
      await clickElement(toggle)
      await waitForCondition(() => !!group.querySelector('[role="alert"]'), 'save failure shown')
      expect(toggle.getAttribute('aria-checked')).toBe('true')
    } finally {
      harness.cleanup()
    }
  })

  it('follows a change made in another window or by switching accounts', async () => {
    const harness = createReactHarness()
    try {
      await renderWithAppProviders(harness, createNode(HelpImproveSettingGroup, {}), { auth: user })
      const toggle = () => byTestId(harness.container, 'settings-help-improve')!.querySelector<HTMLElement>('[role="switch"]')!
      expect(toggle().getAttribute('aria-checked')).toBe('true')
      await answer(async () => ({ eligible: true, context: scope, decision: 'denied' }))
      await waitForCondition(() => toggle().getAttribute('aria-checked') === 'false', 'switch follows main process')
    } finally {
      harness.cleanup()
    }
  })
})
