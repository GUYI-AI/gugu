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
import type { SessionpageSessionCreateOptions } from '@gugu/session-core/session-record/contract'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { revealPhoneControl } from '../../../../../../../tests/support/phoneControlTargets'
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
function Harness({ groupFolder = false }: { groupFolder?: boolean }) {
  const [machineId, setMachine] = useState('Mac')
  const [selection, setSelection] = useState<CreateSelection>({ harness: 'codex', model: null, effort: null, permissionMode: null })
  const [skills, setSkills] = useState<CreationSkill[]>([])
  return <><CreateTarget machines={machines} machine={machines.find((m) => m.device.device_id === machineId)} machineLabel={(d) => d.label}
    onMachine={setMachine} busy={false}
    groupFolder={groupFolder ? { open: false, onFolder: () => undefined } : undefined}
    configuration={{ options, selection, onChange: setSelection, models: null, modelsState: 'ready', skills, onSkills: setSkills }} />
    <div style={{ flex: '0 0 auto' }}><ChatComposer mobile editorOptions={{ inputTestId: 'chat-composer' }} onSubmit={vi.fn()} inputHeader={<SelectedCreationSkills skills={skills} onChange={setSkills} />} /></div>
  </>
}
afterEach(() => { root?.unmount(); host?.remove(); root = null; host = null; document.documentElement.removeAttribute('data-theme') })
async function mount(theme: 'light' | 'dark' = 'dark', locale: 'zh-CN' | 'en-US' = 'zh-CN', groupFolder = false) {
  followRendererSession('SIGNED_IN', 'phone-controls-browser')
  await page.viewport(390, 844)
  setLocalePreference(locale)
  document.documentElement.dataset.theme = theme
  host = document.body.appendChild(document.createElement('div')); host.dataset.phoneShell = ''; host.className = 'gg-aw-create-host'
  host.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column;justify-content:flex-end;padding:16px'
  root = createRoot(host); root.render(<LocalizationProvider><SessionUiTheme theme={theme}><MessageProvider locale={locale} translate={translateSessionMessage}><Harness groupFolder={groupFolder} /></MessageProvider></SessionUiTheme></LocalizationProvider>)
  await until('composer', () => !!host?.querySelector('[contenteditable]'))
  ;(host!.querySelector('[contenteditable]') as HTMLElement).blur()
  await until('configuration controls visible', () => !host?.querySelector('[data-phone-composer-controls][data-editing]'))
  return host.querySelector<HTMLElement>('[contenteditable]')!
}
// Owner 2026-11-16 13:27: configuration is available before typing;
// A draft continues to hide the menu after typing stops.
it.each(['light', 'dark'] as const)('%s: configure first, then a text draft hides controls without replacing the editor', async theme => {
  const editor = await mount(theme)
  const blur = vi.fn(), end = vi.fn(); editor.addEventListener('blur', blur); editor.addEventListener('compositionend', end)
  await page.getByTestId('agent-watch-create-model-device').click()
  await page.getByRole('radio', { name: 'Cloud' }).click()
  await page.getByRole('button', { name: '关闭', exact: true }).click()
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
  await mount(); await page.viewport(320, 640)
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
it('hides the skills entry for a phone target and restores it for a computer without replacing the input', async () => {
  const editor = await mount()
  await page.getByTestId('agent-watch-create-model-device').click()
  await page.getByRole('radio', { name: 'Phone' }).click()
  await page.getByRole('button', { name: '关闭', exact: true }).click()
  expect(host!.querySelector('[data-testid="agent-watch-create-skills"]')).toBeNull()
  expect(host!.querySelector('[contenteditable]')).toBe(editor)
  expect(editor.textContent?.trim()).toBe('')
  expect(document.body.textContent).not.toContain('暂不提供')
  await page.getByTestId('agent-watch-create-model-device').click()
  await page.getByRole('radio', { name: 'Mac', exact: true }).click()
  await page.getByRole('button', { name: '关闭', exact: true }).click()
  await expect.element(page.getByTestId('agent-watch-create-skills')).toBeVisible()
  expect(host!.querySelector('[contenteditable]')).toBe(editor)
})

it.each([['zh-CN', 'dark'], ['zh-CN', 'light'], ['en-US', 'dark'], ['en-US', 'light']] as const)('%s %s: the machine control names the machine and the labels fit at 390px without scrolling', async (locale, theme) => {
  await mount(theme, locale)
  const row = host!.querySelector<HTMLElement>('[data-phone-composer-controls]')!
  const buttons = [...row.querySelectorAll<HTMLButtonElement>('.gg-phone-composer-control')]
  expect(buttons.map((button) => button.textContent)).toEqual(locale === 'zh-CN' ? ['Mac', '技能'] : ['Mac', 'Skills'])
  expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth)
  for (const button of buttons) {
    const box = button.getBoundingClientRect(), label = button.querySelector<HTMLElement>('.gg-phone-composer-control-label')!
    expect(box.right).toBeLessThanOrEqual(390)
    expect(Math.abs(box.top - buttons[0]!.getBoundingClientRect().top)).toBeLessThan(1)
    expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth)
  }
})

it('a long machine name is cut short inside the row and the menu says where it runs', async () => {
  machines[0]!.device.label = 'MacBook Pro of the design team (studio)'
  try {
    await mount('dark', 'en-US')
    const row = host!.querySelector<HTMLElement>('[data-phone-composer-controls]')!
    const label = host!.querySelector<HTMLElement>('[data-testid="agent-watch-create-model-device"] .gg-phone-composer-control-label')!
    expect(label.textContent).toBe('MacBook Pro of the design team (studio)')
    expect(label.scrollWidth).toBeGreaterThan(label.clientWidth)
    expect(getComputedStyle(label).textOverflow).toBe('ellipsis')
    expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth)
    await page.getByTestId('agent-watch-create-model-device').click()
    await expect.element(page.getByRole('heading', { name: 'Where to run it', exact: true })).toBeVisible()
    // Design review 12-05: the machines follow the title directly, no 「Run on」 line above them.
    const sheet = document.querySelector<HTMLElement>('[data-testid="agent-watch-create-controls-sheet"]')!
    expect(sheet.textContent).not.toContain('Run on')
  } finally { machines[0]!.device.label = 'Mac' }
})

it('keeps narrow English controls on one line without unnecessary scrolling and opens the final control', async () => {
  await mount('dark', 'en-US')
  await page.viewport(320, 640)
  const row = host!.querySelector<HTMLElement>('[data-phone-composer-controls]')!
  const buttons = [...row.querySelectorAll<HTMLButtonElement>('.gg-phone-composer-control')]
  const items = row.querySelector<HTMLElement>('.gg-phone-composer-controls-items')!
  expect(items.scrollWidth).toBeLessThanOrEqual(items.clientWidth)
  expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth)
  for (const button of buttons) {
    expect(button.querySelectorAll('svg')).toHaveLength(1)
    await revealPhoneControl(items, button)
    expect(button.getBoundingClientRect().top).toBe(buttons[0]!.getBoundingClientRect().top)
    const label = button.querySelector<HTMLElement>('.gg-phone-composer-control-label')!
    expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth)
  }
  await page.elementLocator(buttons.at(-1)!).click()
  await expect.element(page.getByRole('searchbox', { name: 'Search skills' })).toBeVisible()
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320)
})

it.each([['zh-CN', 'dark'], ['zh-CN', 'light'], ['en-US', 'dark'], ['en-US', 'light']] as const)('%s %s: group tasks keep three controls and choose the agent inside the machine control', async (locale, theme) => {
  const editor = await mount(theme, locale, true)
  const blur = vi.fn(), end = vi.fn()
  editor.addEventListener('blur', blur); editor.addEventListener('compositionend', end)
  const row = host!.querySelector<HTMLElement>('[data-phone-composer-controls]')!
  const buttons = [...row.querySelectorAll<HTMLButtonElement>('.gg-phone-composer-control')]
  expect(buttons.map(button => button.textContent)).toEqual(locale === 'zh-CN' ? ['Mac', '文件夹', '技能'] : ['Mac', 'Folder', 'Skills'])
  expect(host!.querySelector('[data-testid="agent-watch-create-agent"]')).toBeNull()
  expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth)
  for (const button of buttons) expect(Math.abs(button.getBoundingClientRect().top - buttons[0]!.getBoundingClientRect().top)).toBeLessThan(1)
  await page.getByTestId('agent-watch-create-model-device').click()
  const harness = () => document.querySelector<HTMLButtonElement>('[data-testid="agent-watch-create-options-drill"][data-dimension="harness"]')
  await until('agent choice in Work', () => !!harness())
  await page.getByRole('button', { name: locale === 'zh-CN' ? /智能体.*Codex/ : /Agent.*Codex/ }).click()
  expect(host!.querySelector('[data-testid="agent-watch-create-model-device"]')!.hasAttribute('data-active')).toBe(true)
  await expect.element(page.getByRole('radio', { name: 'Claude Code', exact: true })).toBeVisible()
  await page.getByRole('radio', { name: 'Claude Code', exact: true }).click()
  await until('selected agent shown in Work', () => harness()?.textContent?.includes('Claude Code') === true)
  expect(document.activeElement).not.toBe(editor); expect(blur).not.toHaveBeenCalled(); expect(end).not.toHaveBeenCalled()
  expect(host!.querySelector('[contenteditable]')).toBe(editor)
})

it('omits search only for an actually empty skill catalog', async () => {
  await mount()
  await page.getByTestId('agent-watch-create-skills').click()
  await expect.element(page.getByRole('searchbox', { name: '搜索技能' })).toBeVisible()
  await page.getByRole('button', { name: '关闭', exact: true }).click()
  await page.getByTestId('agent-watch-create-model-device').click()
  await page.getByRole('button', { name: /智能体/ }).click()
  await page.getByRole('radio', { name: 'Pi', exact: true }).click()
  await page.getByRole('button', { name: '关闭', exact: true }).click()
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


it.each([false, true])('group task=%s: controls hide on editor focus and return without moving the input', async groupFolder => {
  const editor = await mount('dark', 'zh-CN', groupFolder)
  const row = host!.querySelector<HTMLElement>('[data-phone-composer-controls]')!
  const input = host!.querySelector<HTMLElement>('[data-slot="composer-input"]')!
  const top = input.getBoundingClientRect().top
  editor.focus()
  await until('controls hidden for editing', () => row.hasAttribute('hidden'))
  expect(row.getBoundingClientRect().height).toBe(0)
  expect(input.getBoundingClientRect().top).toBe(top)
  editor.blur()
  await until('controls return after blur', () => !row.hasAttribute('hidden'))
  expect(input.getBoundingClientRect().top).toBe(top)
})
