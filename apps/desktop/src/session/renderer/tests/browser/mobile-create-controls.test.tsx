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
import { SelectedCreationSkills } from '@/components/session-watch/CreateSkills'
import type { CreationSkill } from '@/components/session-watch/create-skills'
import type { CreateMachine } from '@/components/session-watch/create-target'
import type { CreateSelection } from '@/components/session-watch/create-session-form'
import type { SessionpageSessionCreateModels, SessionpageSessionCreateOptions } from '@gugu/session-core/session-record/contract'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

vi.mock('@/components/session-watch/sessionpage-rpc', () => ({ machineRpc: () => ({ sessionTimeline: {
  sessionCreateSkills: async (input: { harness: string }) => ({ ok: true, value: { skills: input.harness === 'pi' ? [] : [{ id: '/native/meeting/SKILL.md', name: '会议记录', description: '整理会议记录与待办事项' }, { id: '/native/code/SKILL.md', name: '代码检查', description: '检查代码中的问题' }] } }),
} }) }))
const machines: CreateMachine[] = ['Mac', 'Cloud'].map((name) => ({ device: { device_id: name, label: name, hostname: name, platform: 'darwin', status: 'online', is_online: true, last_seen_at: '2026-11-15T00:00:00Z', capabilities: { terminals: [], runtimes: ['codex'] } }, localProjectId: null, path: null, available: true }))
machines.push({ ...machines[0]!, device: { ...machines[0]!.device, device_id: 'Phone', label: 'Phone', platform: 'ios', capabilities: { terminals: [], runtimes: ['pi'], host_kind: 'phone', host_runtime_capability: 1 } } })
const options: SessionpageSessionCreateOptions = { projects: [], lastUsed: null, harnesses: ['codex', 'claude', 'pi'].map((id) => ({ id, name: id === 'codex' ? 'Codex' : id === 'claude' ? 'Claude Code' : 'Pi', status: 'available', watchable: true, sessionViews: ['general'], permissionModes: [] })) }
let root: Root | null = null, host: HTMLDivElement | null = null
// `create`: a new Agent's row (its place, which names the computer, then its agent); `session`: an existing session's,
// where skills are configured.
type Mode = { kind: 'create'; place?: string; modelName?: string } | { kind: 'session'; harness?: string }
function Harness({ mode }: { mode: Mode }) {
  const modelName = mode.kind === 'create' ? mode.modelName : undefined
  const [selection, setSelection] = useState<CreateSelection>({ harness: mode.kind === 'session' ? mode.harness ?? 'codex' : modelName ? 'claude' : 'codex',
    model: modelName ? 'long-model' : null, effort: null, permissionMode: null })
  const models: SessionpageSessionCreateModels | null = modelName ? { harness: 'claude', transport: 'acp',
    models: [{ id: 'long-model', name: modelName, source: 'harness' }], selected: 'long-model', efforts: [],
    selectedEffort: null, harnessState: 'ready', harnessReason: null, guguReason: null } : null
  const [skills, setSkills] = useState<CreationSkill[]>([])
  return <><CreateTarget machine={machines[0]} machineLabel={(d) => d.label} busy={false}
    place={mode.kind === 'create' ? { label: mode.place ?? 'Mac · build', open: false, onFolder: () => undefined } : undefined}
    existingSession={mode.kind === 'session' ? { agentName: 'Codex' } : undefined}
    configuration={{ options, selection, onChange: setSelection, models, modelsState: 'ready', skills, onSkills: setSkills }} />
    <div style={{ flex: '0 0 auto' }}><ChatComposer mobile editorOptions={{ inputTestId: 'chat-composer' }} onSubmit={vi.fn()} inputHeader={<SelectedCreationSkills skills={skills} onChange={setSkills} />} /></div>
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
// Owner 2026-11-16 13:27: configuration is available before typing;
// A draft continues to hide the menu after typing stops.
it.each(['light', 'dark'] as const)('%s: configure first, then a text draft hides controls without replacing the editor', async theme => {
  const editor = await mount(theme, 'zh-CN', { kind: 'session' })
  const blur = vi.fn(), end = vi.fn(); editor.addEventListener('blur', blur); editor.addEventListener('compositionend', end)
  await page.getByTestId('agent-watch-create-skills').click()
  const panel = document.querySelector<HTMLElement>('[data-testid="agent-watch-create-controls-sheet"]')!
  const skillsControl = host!.querySelector<HTMLButtonElement>('[data-testid="agent-watch-create-skills"]')!
  const work = host!.querySelector<HTMLButtonElement>('[data-testid="agent-watch-create-model-device"]')!
  await Promise.all(panel.getAnimations().map(animation => animation.finished))
  expect(panel.getBoundingClientRect().width).toBe(320)
  expect(skillsControl.getBoundingClientRect().top - panel.getBoundingClientRect().bottom).toBeCloseTo(8)
  expect(panel.querySelector('.gg-phone-composer-sheet-handle')).toBeNull()
  expect(skillsControl.getAttribute('aria-expanded')).toBe('true')
  expect(work.getAttribute('aria-expanded')).toBe('false')
  await page.getByRole('checkbox', { name: /会议记录/ }).click()
  await until('skill tag alone does not hide the menu', () => !!host?.querySelector('[data-testid="agent-watch-create-skill-tags"]') && !host?.querySelector('[data-phone-composer-controls][data-editing]'))
  expect(host!.querySelector('[contenteditable]')).toBe(editor)
  await page.getByTestId('chat-composer').fill('正在输入中文\n第二行')
  await until('text draft hides the menu', () => !!host?.querySelector('[data-phone-composer-controls][data-editing]'))
  expect(editor.textContent).toBe('正在输入中文第二行')
  expect(editor.closest('[data-slot="composer-input"]')!.querySelector('[data-testid="agent-watch-create-skill-tags"]')).not.toBeNull()
  expect(host!.querySelector('[contenteditable]')).toBe(editor)
  expect(blur).not.toHaveBeenCalled(); expect(end).not.toHaveBeenCalled()
  await page.getByRole('button', { name: '移除技能 会议记录' }).click()
  expect(editor.textContent).toBe('正在输入中文第二行')
})
it('search is intentional, filters the real catalog and keeps a narrow sheet in the visible viewport', async () => {
  await mount('dark', 'zh-CN', { kind: 'session' }); await page.viewport(320, 640)
  await page.getByTestId('agent-watch-create-skills').click()
  await page.getByRole('searchbox', { name: '搜索技能' }).fill('代码')
  await expect.element(page.getByRole('checkbox', { name: /代码检查/ })).toBeVisible()
  expect(document.body.textContent).not.toContain('整理会议记录与待办事项')
  const panel = document.querySelector<HTMLElement>('[data-testid="agent-watch-create-controls-sheet"]')!
  await Promise.all(panel.getAnimations().map((a) => a.finished))
  const box = panel.getBoundingClientRect(); expect(box.left).toBeGreaterThanOrEqual(12); expect(box.right).toBeLessThanOrEqual(308); expect(box.bottom).toBeLessThanOrEqual(640)
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320)
})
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
  expect(buttons.map((button) => button.querySelector('.gg-phone-composer-control-label')?.textContent)).toEqual(['Mac · build', 'Codex'])
  expect(host!.querySelector('[data-testid="agent-watch-create-skills"]')).toBeNull()
  expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth)
  for (const button of buttons) {
    const box = button.getBoundingClientRect(), label = button.querySelector<HTMLElement>('.gg-phone-composer-control-label')!
    expect(box.right).toBeLessThanOrEqual(390)
    expect(box.width).toBeCloseTo(buttons[0]!.getBoundingClientRect().width)
    expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth)
  }
})

it.each([[360, 'en-US'], [390, 'en-US'], [360, 'zh-CN'], [390, 'zh-CN']] as const)(
  '%ipx %s: the agent and long place labels wrap instead of truncating', async (width, locale) => {
  const place = locale === 'en-US' ? 'MacBook Pro · a very long project folder name for the design team and all their files'
    : 'MacBook Pro · 一个用于验证工作位置在手机上能完整显示的很长很长的项目文件夹名称'
  const model = locale === 'en-US' ? 'Claude Opus with a deliberately extended native model display name'
    : 'Claude Opus 这是一个用于验证手机模型名称能够完整换行显示的超长模型'
  await mount('dark', locale, { kind: 'create', place, modelName: model })
  await page.viewport(width, 844)
  const row = host!.querySelector<HTMLElement>('[data-phone-composer-controls]')!
  const work = host!.querySelector('[data-testid="agent-watch-create-model-device"]')!
  expect(work.querySelector('.gg-phone-composer-control-caption')!.textContent).toBe(locale === 'en-US' ? 'Agent' : '智能体')
  const labels = [...row.querySelectorAll<HTMLElement>('.gg-phone-composer-control-label')]
  expect(labels.map(label => label.textContent)).toEqual([place, `Claude Code · ${model}`])
  for (const label of labels) {
    const range = document.createRange()
    range.selectNodeContents(label)
    const lines = [...range.getClientRects()]
    const button = label.closest('button')!.getBoundingClientRect()
    expect(lines.length).toBeGreaterThan(1)
    expect(lines.every(line => line.left >= button.left && line.right <= button.right
      && line.top >= button.top && line.bottom <= button.bottom)).toBe(true)
    expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth)
  }
  expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth)
  await page.getByTestId('agent-watch-create-model-device').click()
  await expect.element(page.getByRole('heading', { name: locale === 'en-US' ? 'Agent and model' : '智能体和模型', exact: true })).toBeVisible()
  // The folder decides the computer (owner 12-06): the agent's sheet lists no machines.
  const sheet = document.querySelector<HTMLElement>('[data-testid="agent-watch-create-controls-sheet"]')!
  expect(sheet.querySelector('[data-dimension="machine"]')).toBeNull()
})

it('keeps both stacked English controls fully visible at 320px and opens the second control', async () => {
  await mount('dark', 'en-US')
  await page.viewport(320, 640)
  const row = host!.querySelector<HTMLElement>('[data-phone-composer-controls]')!
  const buttons = [...row.querySelectorAll<HTMLButtonElement>('.gg-phone-composer-control')]
  const items = row.querySelector<HTMLElement>('.gg-phone-composer-controls-items')!
  expect(items.scrollWidth).toBeLessThanOrEqual(items.clientWidth)
  expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth)
  for (const button of buttons) {
    expect(button.querySelector('svg:last-child')?.getBoundingClientRect().right).toBeLessThan(320)
    expect(button.getBoundingClientRect().width).toBeCloseTo(buttons[0]!.getBoundingClientRect().width)
    const label = button.querySelector<HTMLElement>('.gg-phone-composer-control-label')!
    expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth)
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
  expect(buttons.map(button => button.querySelector('.gg-phone-composer-control-label')?.textContent)).toEqual(['Mac · build', 'Codex'])
  expect(host!.querySelector('[data-testid="agent-watch-create-agent"]')).toBeNull()
  expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth)
  expect(buttons[0]!.getBoundingClientRect().bottom).toBeLessThanOrEqual(buttons[1]!.getBoundingClientRect().top)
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

it('omits search only for an actually empty skill catalog', async () => {
  await mount('dark', 'zh-CN', { kind: 'session' })
  await page.getByTestId('agent-watch-create-skills').click()
  await expect.element(page.getByRole('searchbox', { name: '搜索技能' })).toBeVisible()
  root!.unmount(); host!.remove()
  await mount('dark', 'zh-CN', { kind: 'session', harness: 'pi' })
  await page.getByTestId('agent-watch-create-skills').click()
  await expect.element(page.getByText('没有可用的技能', { exact: true })).toBeVisible()
  expect(document.querySelector('[data-testid=agent-watch-create-controls-sheet] input[type=search]')).toBeNull()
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
  for (const [index, button] of buttons.entries()) {
    const box = button.getBoundingClientRect(), style = getComputedStyle(button)
    const icons = button.querySelectorAll('svg'), icon = icons[0]!.getBoundingClientRect()
    const label = button.querySelector('.gg-phone-composer-control-label')!.getBoundingClientRect()
    expect(icons).toHaveLength(1)
    expect([style.paddingLeft, style.paddingRight]).toEqual(['12px', '12px'])
    expect(box.height).toBe(44)
    expect(icon.left - box.left).toBe(12)
    expect(label.left - icon.right).toBe(4)
    expect(box.y).toBe(buttons[0]!.getBoundingClientRect().y)
    if (index) expect(box.left - buttons[index - 1]!.getBoundingClientRect().right).toBe(8)
  }
})


it.each([{ kind: 'create' }, { kind: 'session' }] as const)('$kind: editor stays in place when controls respond to focus', async mode => {
  const editor = await mount('dark', 'zh-CN', mode)
  const row = host!.querySelector<HTMLElement>('[data-phone-composer-controls]')!
  const input = host!.querySelector<HTMLElement>('[data-slot="composer-input"]')!
  const top = input.getBoundingClientRect().top
  editor.focus()
  if (mode.kind === 'session') {
    await until('session controls hide for editing', () => row.hasAttribute('hidden'))
    expect(row.getBoundingClientRect().height).toBe(0)
  } else {
    expect(row.hasAttribute('hidden')).toBe(false)
    expect(row.getBoundingClientRect().height).toBeGreaterThan(0)
  }
  expect(input.getBoundingClientRect().top).toBe(top)
  editor.blur()
  await until('controls return after blur', () => !row.hasAttribute('hidden'))
  expect(input.getBoundingClientRect().top).toBe(top)
})
