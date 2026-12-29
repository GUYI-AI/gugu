import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { ChatComposer, MessageProvider } from '@gugu/session-ui/react/components'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { SessionUiTheme } from '@/components/sessionpage/SessionUiTheme'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import '@/i18n/registerMessagingCatalog'
import { followRendererSession } from '@/lib/replica'
import { PhoneComposerControl, PhoneComposerControlRow } from '@/mobile/composer/PhoneComposerControls'
import { Monitor, Sparkles, Hash, Users } from '@/lib/icons'
import { CreateTarget } from '@/components/session-watch/CreateTarget'
import type { CreateMachine } from '@/components/session-watch/create-target'
import type { CreateSelection } from '@/components/session-watch/create-session-form'
import type { SessionpageSessionCreateOptions } from '@gugu/session-core/session-record/contract'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

const machines: CreateMachine[] = ['Mac', 'Cloud'].map((name) => ({ device: { device_id: name, label: name, hostname: name, platform: 'darwin', status: 'online', is_online: true, last_seen_at: '2026-11-15T00:00:00Z', capabilities: { terminals: [], runtimes: ['codex'] } }, localProjectId: null, path: null, available: true }))
machines.push({ ...machines[0]!, device: { ...machines[0]!.device, device_id: 'Phone', label: 'Phone', platform: 'ios', capabilities: { terminals: [], runtimes: ['pi'], host_kind: 'phone', host_runtime_capability: 1 } } })
const options: SessionpageSessionCreateOptions = { projects: [], lastUsed: null, harnesses: ['codex', 'claude', 'pi'].map((id) => ({ id, name: id === 'codex' ? 'Codex' : id === 'claude' ? 'Claude Code' : 'Pi', status: 'available', watchable: true, sessionViews: ['general'], permissionModes: [] })) }
let root: Root | null = null, host: HTMLDivElement | null = null
// `create`: a new Agent's choices (no key below the input: the page's words open the sheet); `session`: an existing
// session's, where skills are configured.
type Mode = { kind: 'create' } | { kind: 'session'; harness?: string }
const openSheet: { current: (() => void) | null } = { current: null }
function Harness({ mode }: { mode: Mode }) {
  const [selection, setSelection] = useState<CreateSelection>({ harness: mode.kind === 'session' ? mode.harness ?? 'codex' : 'codex',
    model: null, effort: null, permissionMode: null })
  return <>
    <div style={{ flex: '0 0 auto' }}><ChatComposer mobile renderPhoneHeader={() => <CreateTarget machine={machines[0]} machineLabel={(d) => d.label} busy={false}
    newAgent={mode.kind === 'create'}
    existingSession={mode.kind === 'session' ? { agentName: 'Codex' } : undefined}
    configuration={{ options, selection, onChange: setSelection, models: null, modelsState: 'ready', openSheet }} />} editorOptions={{ inputTestId: 'chat-composer' }} onSubmit={vi.fn()} /></div>
  </>
}
afterEach(() => { root?.unmount(); host?.remove(); root = null; host = null; document.documentElement.removeAttribute('data-theme') })
async function mount(theme: 'light' | 'dark' = 'dark', locale: 'zh-CN' | 'en-US' = 'zh-CN', mode: Mode = { kind: 'create' }) {
  followRendererSession('SIGNED_IN', 'phone-controls-browser')
  await page.viewport(390, 844)
  setLocalePreference(locale)
  document.documentElement.dataset.theme = theme
  host = document.body.appendChild(document.createElement('div')); host.dataset.phoneShell = ''; host.className = 'gg-aw-create-host'
  host.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column;justify-content:flex-end;padding:16px'
  root = createRoot(host); root.render(<LocalizationProvider><SessionUiTheme theme={theme}><MessageProvider locale={locale} translate={translateSessionMessage}><Harness mode={mode} /></MessageProvider></SessionUiTheme></LocalizationProvider>)
  await until('composer', () => !!host?.querySelector('[contenteditable]'))
  ;(host!.querySelector('[contenteditable]') as HTMLElement).blur()
  await until('configuration controls visible', () => !host?.querySelector('[data-phone-composer-controls][data-editing]'))
  return host.querySelector<HTMLElement>('[contenteditable]')!
}
it('does not reserve an attachment gutter when creation has no attachment adapter', async () => {
  const editor = await mount()
  const input = editor.closest<HTMLElement>('[data-slot="composer-input"]')!
  expect(host!.querySelector('[data-phone-attachment]')).toBeNull()
  expect(getComputedStyle(input).paddingLeft).toBe('16px')
  const left = editor.getBoundingClientRect().left
  await page.getByTestId('chat-composer').fill('一行文字')
  expect(editor.getBoundingClientRect().left).toBe(left)
  await page.getByTestId('chat-composer').fill('')
  expect(editor.getBoundingClientRect().left).toBe(left)
  expect(host!.querySelector('[contenteditable]')).toBe(editor)
})
it.each([['zh-CN', 'dark'], ['zh-CN', 'light'], ['en-US', 'dark'], ['en-US', 'light']] as const)('%s %s: a new Agent has no key below the input and chooses its agent inside its sheet', async (locale, theme) => {
  const editor = await mount(theme, locale)
  const blur = vi.fn(), end = vi.fn()
  editor.addEventListener('blur', blur); editor.addEventListener('compositionend', end)
  expect(host!.querySelectorAll('.gg-phone-composer-control')).toHaveLength(0)
  act(() => openSheet.current!())
  const harness = () => document.querySelector<HTMLButtonElement>('[data-testid="agent-watch-create-options-drill"][data-dimension="harness"]')
  await until('agent choice in the sheet', () => !!harness())
  await page.elementLocator(harness()!).click()
  await expect.element(page.getByRole('radio', { name: 'Claude Code', exact: true })).toBeVisible()
  await page.getByRole('radio', { name: 'Claude Code', exact: true }).click()
  await until('selected agent shown in the sheet', () => harness()?.textContent?.includes('Claude Code') === true)
  expect(document.activeElement).not.toBe(editor); expect(blur).not.toHaveBeenCalled(); expect(end).not.toHaveBeenCalled()
  expect(host!.querySelector('[contenteditable]')).toBe(editor)
})

it.each([360, 390])('%ipx: four shared controls retain equal padding and fit without scrolling', async width => {
  await mount()
  await page.viewport(width, 844)
  root!.render(<PhoneComposerControlRow>{[
    ['工作', <Monitor />], ['技能', <Sparkles />], ['话题', <Hash />], ['智能体', <Users />],
  ].map(([label, icon], index) => <PhoneComposerControl key={index} label={String(label)} icon={icon} testId={`shared-control-${index}`} onClick={() => {}} />)}</PhoneComposerControlRow>)
  await until('four shared controls', () => host!.querySelectorAll('[data-phone-composer-controls] .gg-phone-composer-control').length === 4)
  const row = host!.querySelector<HTMLElement>('[data-phone-composer-controls]')!
  const buttons = [...row.querySelectorAll<HTMLButtonElement>('.gg-phone-composer-control')]
  expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth)
  const gap = (row.clientWidth - 4 * 44) / 5
  for (const [index, button] of buttons.entries()) {
    const box = button.getBoundingClientRect(), icon = button.querySelector('svg')!.getBoundingClientRect()
    expect([box.width, box.height]).toEqual([44, 32])
    expect(box.left - row.getBoundingClientRect().left).toBeCloseTo(gap * (index + 1) + 44 * index, 1)
    expect(icon.left - box.left).toBe(10)
    expect(icon.top - box.top).toBe(4)
  }
})


it('the session editor stays in place when controls respond to focus', async () => {
  const editor = await mount('dark', 'zh-CN', { kind: 'session' })
  const row = host!.querySelector<HTMLElement>('[data-phone-composer-controls]')!
  const input = host!.querySelector<HTMLElement>('[data-slot="composer-input"]')!
  const top = input.getBoundingClientRect().top
  editor.focus()
  expect(row.hidden).toBe(false)
  expect(row.getBoundingClientRect().height).toBe(32)
  expect(input.getBoundingClientRect().top).toBe(top)
  editor.blur()
  await until('controls return after blur', () => !row.hasAttribute('hidden'))
  expect(input.getBoundingClientRect().top).toBe(top)
})

it('a new Agent of a harness tried in the sandbox has it in its sheet, off until switched on', async () => {
  const [codex] = options.harnesses
  codex!.sandbox = true
  codex!.permissionModes = ['read-only', 'full-access']
  try {
    await mount('light')
    act(() => openSheet.current!())
    const permission = () => document.querySelector<HTMLElement>('[data-testid="agent-watch-create-options-drill"][data-dimension="permission"]')
    await until('permission row in the sheet', () => !!permission())
    await page.elementLocator(permission()!).click()
    const toggle = () => document.querySelector<HTMLElement>('[data-testid="isolated-run-row"] [role="switch"]')
    await until('the switch below the permission tiers', () => !!toggle())
    expect(toggle()!.getAttribute('aria-checked')).toBe('false')
    const explanation = () => document.querySelector<HTMLElement>('[data-slot="popover-content"]')
    expect(explanation()).toBeNull()
    await page.elementLocator(document.querySelector<HTMLElement>('[data-testid="isolated-run-row"] [aria-label="详情"]')!).click()
    await until('the explanation on a press', () => !!explanation()?.textContent?.includes('只能改项目文件夹'))
    await userEvent.keyboard('{Escape}')
    await until('explanation closed, sheet still there', () => !explanation() && !!toggle())
    await page.elementLocator(toggle()!).click()
    await until('sandbox on', () => toggle()?.getAttribute('aria-checked') === 'true')
  } finally { delete codex!.sandbox; codex!.permissionModes = [] }
})
