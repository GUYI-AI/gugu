import { useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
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
import type { SessionpageSessionCreateModels, SessionpageSessionCreateOptions } from '@gugu/session-core/session-record/contract'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { installTextScale } from '@/mobile/textScale'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

const machines: CreateMachine[] = ['Mac', 'Cloud'].map((name) => ({ device: { device_id: name, label: name, hostname: name, platform: 'darwin', status: 'online', is_online: true, last_seen_at: '2026-11-15T00:00:00Z', capabilities: { terminals: [], runtimes: ['codex'] } }, localProjectId: null, path: null, available: true }))
machines.push({ ...machines[0]!, device: { ...machines[0]!.device, device_id: 'Phone', label: 'Phone', platform: 'ios', capabilities: { terminals: [], runtimes: ['pi'], host_kind: 'phone', host_runtime_capability: 1 } } })
const options: SessionpageSessionCreateOptions = { projects: [], lastUsed: null, harnesses: ['codex', 'claude', 'pi'].map((id) => ({ id, name: id === 'codex' ? 'Codex' : id === 'claude' ? 'Claude Code' : 'Pi', status: 'available', watchable: true, sessionViews: ['general'], permissionModes: [] })) }
let root: Root | null = null, host: HTMLDivElement | null = null
// `create`: a new Agent's row (its place, which names the computer, then its agent); `session`: an existing session's,
// where skills are configured.
type Mode = { kind: 'create'; place?: string; modelName?: string; harnessName?: string } | { kind: 'session'; harness?: string }
function Harness({ mode }: { mode: Mode }) {
  const modelName = mode.kind === 'create' ? mode.modelName : undefined
  const [selection, setSelection] = useState<CreateSelection>({ harness: mode.kind === 'session' ? mode.harness ?? 'codex' : modelName ? 'claude' : 'codex',
    model: modelName ? 'long-model' : null, effort: null, permissionMode: null })
  const models: SessionpageSessionCreateModels | null = modelName ? { harness: 'claude', transport: 'acp',
    models: [{ id: 'long-model', name: modelName, source: 'harness' }], selected: 'long-model', efforts: [],
    selectedEffort: null, harnessState: 'ready', harnessReason: null, guguReason: null } : null
  const createOptions = mode.kind === 'create' && mode.harnessName
    ? { ...options, harnesses: options.harnesses.map(harness => harness.id === 'claude' ? { ...harness, name: mode.harnessName! } : harness) } : options
  return <>
    <div style={{ flex: '0 0 auto' }}><ChatComposer mobile renderPhoneHeader={() => <CreateTarget machine={machines[0]} machineLabel={(d) => d.label} busy={false}
    place={mode.kind === 'create' ? { label: mode.place ?? 'Mac · build', open: false, onFolder: () => undefined } : undefined}
    existingSession={mode.kind === 'session' ? { agentName: 'Codex' } : undefined}
    configuration={{ options: createOptions, selection, onChange: setSelection, models, modelsState: 'ready' }} />} editorOptions={{ inputTestId: 'chat-composer' }} onSubmit={vi.fn()} /></div>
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
it.each([['zh-CN', 'dark'], ['zh-CN', 'light'], ['en-US', 'dark'], ['en-US', 'light']] as const)('%s %s: a new Agent\'s row is the desktop\'s — its place naming the computer, then its agent, no skills — and fits at 390px', async (locale, theme) => {
  await mount(theme, locale)
  const row = host!.querySelector<HTMLElement>('[data-phone-composer-controls]')!
  const buttons = [...row.querySelectorAll<HTMLButtonElement>('.gg-phone-composer-control')]
  expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([expect.stringContaining('Mac · build'), expect.stringContaining('Codex')])
  expect(host!.querySelector('[data-testid="agent-watch-create-skills"]')).toBeNull()
  expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth)
  for (const button of buttons) {
    const box = button.getBoundingClientRect()
    expect(box.right).toBeLessThanOrEqual(390)
    expect([box.width, box.height]).toEqual([44, 40])
    for (const y of [box.top + 2, box.bottom - 2]) {
      expect(button.contains(document.elementFromPoint(box.left + box.width / 2, y))).toBe(true)
    }
    expect(button.querySelectorAll('svg')).toHaveLength(1)
  }
})

it('keeps both compact choices below a draft, with their full field names and keyboard focus', async () => {
  const editor = await mount('light', 'en-US')
  const folder = page.getByRole('button', { name: 'Work location Mac · build', exact: true })
  const agent = page.getByRole('button', { name: 'Agent Codex', exact: true })
  await page.getByTestId('chat-composer').fill('unsent task')
  const place = folder.element().getBoundingClientRect(), work = agent.element().getBoundingClientRect()
  expect(place.top).toBe(work.top)
  expect(place.right).toBeLessThan(work.left)
  expect(work.top).toBeGreaterThanOrEqual(editor.getBoundingClientRect().bottom)
  expect(folder.element().querySelector('svg')).not.toBeNull()
  expect(agent.element().querySelector('svg')).not.toBeNull()
  agent.element().focus()
  expect(document.activeElement).toBe(agent.element())
  await expect.element(agent).toHaveAttribute('aria-expanded', 'false')
  await agent.click()
  expect(host!.querySelector('[data-testid="agent-watch-create-model-device"]')!.getAttribute('aria-expanded')).toBe('true')
  expect(editor.textContent).toBe('unsent task')
})

it.each([[360, 'en-US'], [390, 'en-US'], [360, 'zh-CN'], [390, 'zh-CN']] as const)(
  '%ipx %s: long place and model names remain accessible while both controls fit on one line', async (width, locale) => {
  const place = locale === 'en-US' ? 'MacBook Pro · a very long project folder name for the design team and all their files'
    : 'MacBook Pro · 一个用于验证工作位置在手机上能完整显示的很长很长的项目文件夹名称'
  const model = locale === 'en-US' ? 'Claude Opus with a deliberately extended native model display name'
    : 'Claude Opus 这是一个用于验证手机模型名称能够完整换行显示的超长模型'
  await mount('dark', locale, { kind: 'create', place, modelName: model })
  await page.viewport(width, 844)
  const row = host!.querySelector<HTMLElement>('[data-phone-composer-controls]')!
  const work = host!.querySelector('[data-testid="agent-watch-create-model-device"]')!
  expect(work.getAttribute('aria-label')).toBe(`${locale === 'en-US' ? 'Agent' : '智能体'} Claude Code · ${model}`)
  const folder = row.querySelector('[data-testid="agent-watch-create-folder"]')!
  expect(folder.getAttribute('aria-label')).toContain(place)
  expect(folder.getBoundingClientRect().top).toBe(work.getBoundingClientRect().top)
  expect(folder.getBoundingClientRect().right).toBeLessThan(work.getBoundingClientRect().left)
  expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth)
  await page.getByTestId('agent-watch-create-model-device').click()
  await expect.element(page.getByRole('heading', { name: locale === 'en-US' ? 'Agent and model' : '智能体和模型', exact: true })).toBeVisible()
  // The folder decides the computer (owner 12-06): the agent's sheet lists no machines.
  const sheet = document.querySelector<HTMLElement>('[data-testid="agent-watch-create-controls-sheet"]')!
  expect(sheet.querySelector('[data-dimension="machine"]')).toBeNull()
})

it.each(['model', 'path'] as const)('keeps the full phone creation %s label at 375px with 1.25× text size', async (kind) => {
  const modelName = 'Gugu GLM-5.3', place = 'MacBook Pro · /work/mobile/release/assets'
  const previous = window.__guguFontScale, style = document.documentElement.getAttribute('style')
  try {
    window.__guguFontScale = 1.25
    installTextScale()
    await mount('light', 'en-US', { kind: 'create', place, modelName, harnessName: 'Phone Agent' })
    await page.viewport(375, 690)
    await document.fonts.ready
    const id = kind === 'model' ? 'agent-watch-create-model-device' : 'agent-watch-create-folder'
    const value = page.getByTestId(id).element()
    const original = kind === 'model' ? `Phone Agent · ${modelName}` : place
    expect(value.getAttribute('aria-label')).toContain(original)
    expect(value.getBoundingClientRect().height).toBe(40)
    expect(value.querySelector('svg')!.getBoundingClientRect().width).toBe(24)
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(375)
  } finally {
    window.__guguFontScale = previous
    if (style === null) document.documentElement.removeAttribute('style')
    else document.documentElement.setAttribute('style', style)
  }
})

it('keeps a directory wider than the row in the accessible name', async () => {
  const directory = 'W'.repeat(44), place = `Mac · /work/${directory}/final`
  await mount('light', 'en-US', { kind: 'create', place })
  await page.viewport(375, 690)
  const value = page.getByTestId('agent-watch-create-folder').element()
  expect(value.getAttribute('aria-label')).toContain(place)
  expect(value.getBoundingClientRect().width).toBe(44)
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(375)
})

it('keeps both English controls fully visible at 320px and opens the second control', async () => {
  await mount('dark', 'en-US')
  await page.viewport(320, 640)
  const row = host!.querySelector<HTMLElement>('[data-phone-composer-controls]')!
  const buttons = [...row.querySelectorAll<HTMLButtonElement>('.gg-phone-composer-control')]
  const items = row.querySelector<HTMLElement>('.gg-phone-composer-controls-items')!
  expect(items.scrollWidth).toBeLessThanOrEqual(items.clientWidth)
  expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth)
  for (const button of buttons) {
    expect(button.getBoundingClientRect().right).toBeLessThan(320)
    expect(button.getBoundingClientRect().height).toBe(40)
    expect(button.querySelectorAll('svg')).toHaveLength(1)
  }
  await page.elementLocator(buttons.at(-1)!).click()
  await expect.element(page.getByRole('heading', { name: 'Agent and model', exact: true })).toBeVisible()
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320)
})

it.each([['zh-CN', 'dark'], ['zh-CN', 'light'], ['en-US', 'dark'], ['en-US', 'light']] as const)('%s %s: a new Agent chooses its agent inside the agent control, in a group or not', async (locale, theme) => {
  const editor = await mount(theme, locale)
  const blur = vi.fn(), end = vi.fn()
  editor.addEventListener('blur', blur); editor.addEventListener('compositionend', end)
  const row = host!.querySelector<HTMLElement>('[data-phone-composer-controls]')!
  const buttons = [...row.querySelectorAll<HTMLButtonElement>('.gg-phone-composer-control')]
  expect(buttons.map(button => button.getAttribute('aria-label'))).toEqual([expect.stringContaining('Mac · build'), expect.stringContaining('Codex')])
  expect(host!.querySelector('[data-testid="agent-watch-create-agent"]')).toBeNull()
  expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth)
  expect(buttons[0]!.getBoundingClientRect().right).toBeLessThan(buttons[1]!.getBoundingClientRect().left)
  await page.getByTestId('agent-watch-create-model-device').click()
  const harness = () => document.querySelector<HTMLButtonElement>('[data-testid="agent-watch-create-options-drill"][data-dimension="harness"]')
  await until('agent choice in Work', () => !!harness())
  await page.elementLocator(harness()!).click()
  expect(host!.querySelector('[data-testid="agent-watch-create-model-device"]')!.hasAttribute('data-active')).toBe(true)
  await expect.element(page.getByRole('radio', { name: 'Claude Code', exact: true })).toBeVisible()
  await page.getByRole('radio', { name: 'Claude Code', exact: true }).click()
  await until('selected agent shown in Work', () => harness()?.textContent?.includes('Claude Code') === true)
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
    expect([box.width, box.height]).toEqual([44, 40])
    expect(box.left - row.getBoundingClientRect().left).toBeCloseTo(gap * (index + 1) + 44 * index, 1)
    expect(icon.left - box.left).toBe(10)
    expect(icon.top - box.top).toBe(8)
  }
})


it.each([{ kind: 'create' }, { kind: 'session' }] as const)('$kind: editor stays in place when controls respond to focus', async mode => {
  const editor = await mount('dark', 'zh-CN', mode)
  const row = host!.querySelector<HTMLElement>('[data-phone-composer-controls]')!
  const input = host!.querySelector<HTMLElement>('[data-slot="composer-input"]')!
  const top = input.getBoundingClientRect().top
  editor.focus()
  expect(row.hidden).toBe(false)
  expect(row.getBoundingClientRect().height).toBe(40)
  expect(input.getBoundingClientRect().top).toBe(top)
  editor.blur()
  await until('controls return after blur', () => !row.hasAttribute('hidden'))
  expect(input.getBoundingClientRect().top).toBe(top)
})
