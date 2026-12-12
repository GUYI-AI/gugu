// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import TerminalSettingsCard from '@renderer/features/settings/components/TerminalSettingsCard'
import { SESSION_HOST_BRIDGE_KEY } from '@renderer/lib/electron-api'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { queryClient } from '@/lib/replica'
import { TERMINAL_FONT_SIZE_MAX } from '@shared/core/terminals/terminal-settings'
import { clickElement, createReactHarness, typeInto } from '../../../support/testHarness'

const { update, terminal } = vi.hoisted(() => ({
  update: vi.fn(),
  terminal: { fontFamily: 'Unlisted Font', fontSize: 12, autoCopyOnSelection: false, macOptionIsMeta: false, defaultShell: 'system' },
}))
vi.mock('@renderer/features/settings/use-app-settings-key', () => ({
  useAppSettingsKey: () => ({ settings: { state: 'value', value: { value: terminal } }, update, isSaving: false }),
}))

const listInstalledFonts = vi.fn(async (..._args: unknown[]) => ({ success: true, fonts: ['menlo', 'Other Mono', ' Other Mono ', 'Zeta'] }))
let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  queryClient.clear()
  vi.clearAllMocks()
  terminal.fontSize = 12
  harness = createReactHarness()
  vi.stubGlobal(SESSION_HOST_BRIDGE_KEY, {
    invoke: (channel: string, ...args: unknown[]) => {
      if (channel === 'app.listInstalledFonts') return listInstalledFonts(...args)
      if (channel === 'terminals.getTerminalShellAvailability') return Promise.resolve([])
      throw new Error(`Unexpected setting request: ${channel}`)
    },
  })
})
afterEach(() => {
  harness.cleanup()
  queryClient.clear()
  vi.unstubAllGlobals()
})

it('keeps the stored font, filters real font options and accepts a trimmed custom name', async () => {
  await harness.render(<TerminalSettingsCard />)
  const trigger = Array.from(harness.container.querySelectorAll<HTMLButtonElement>('button'))
    .find(button => button.textContent?.includes('Unlisted Font'))!
  expect(trigger).toBeDefined()
  await clickElement(trigger)

  const options = () => Array.from(document.querySelectorAll('[role="option"]'), option => option.textContent)
  await vi.waitFor(() => expect(options()).toEqual(expect.arrayContaining(['Menlo', 'Other Mono', 'Zeta'])))
  expect(options().filter(label => label === 'Other Mono')).toHaveLength(1)
  const placeholder = translateSessionMessage('terminal.fontSearchPlaceholder')
  const input = Array.from(document.querySelectorAll<HTMLInputElement>('input')).find(field => field.placeholder === placeholder)!
  await typeInto(input, ' oThEr ')
  expect(options()).toEqual(['Other Mono'])

  const changed = vi.fn()
  window.addEventListener('terminal-font-changed', changed, { once: true })
  try {
    await typeInto(input, '  Custom Display Font  ')
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(update).toHaveBeenCalledExactlyOnceWith({ fontFamily: 'Custom Display Font' })
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ detail: { fontFamily: 'Custom Display Font' } }))
  } finally {
    window.removeEventListener('terminal-font-changed', changed)
  }
})

it('keeps the increase control disabled at the font-size limit', async () => {
  terminal.fontSize = TERMINAL_FONT_SIZE_MAX
  await harness.render(<TerminalSettingsCard />)
  const controls = Array.from(harness.container.querySelectorAll<HTMLButtonElement>('button[aria-label]'))
  const increase = controls.find(button => button.ariaLabel === translateSessionMessage('terminal.fontSizeIncrease'))!
  const decrease = controls.find(button => button.ariaLabel === translateSessionMessage('terminal.fontSizeDecrease'))!
  expect(increase.disabled).toBe(true)
  await clickElement(increase)
  expect(update).not.toHaveBeenCalled()
  await clickElement(decrease)
  expect(update).toHaveBeenCalledExactlyOnceWith({ fontSize: TERMINAL_FONT_SIZE_MAX - 1 })
})
