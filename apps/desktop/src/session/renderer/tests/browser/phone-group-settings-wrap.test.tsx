import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { GroupMembersSection } from '@/components/chat/GroupMembersSection'
import { SettingsNavRow } from '@/components/chat/groupSettingsUi'
import type { GroupChatSettingsState } from '@/components/chat/useGroupChatSettings'
import { i18n } from '@/i18n'
import { readThemePreference, writeThemePreference } from '@renderer/lib/theme/host-theme'
import { chat, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMainCatalog'
import '@/i18n/registerMessagingCatalog'
import '@/i18n/registerContactsCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'
import '@/mobile/phone-shell.css'
import '../../../../../../../tests/support/forget-workspace'

/** Each test opens the group info anew, as a fresh info tab would (its `at`). */
let openings = 0

vi.mock('@gugu/core/cloud/config', async original => ({ ...await original<object>(), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }))
vi.mock('@/platform', async original => {
  const { platform, ...rest } = await original<typeof import('@/platform')>()
  return { ...rest, platform: { ...platform, kind: 'capacitor' } }
})
vi.mock('@/lib/groups/groupMounts', async original => ({
  ...await original<object>(), useGroupMounts: () => ({ state: 'value', value: [], error: null }),
}))
vi.mock('@renderer/features/sidebar/inner-sidebar-scope', async original => ({ ...await original<object>(), agentHomeGroup: () => null }))

const previousTheme = readThemePreference()
const root = document.documentElement.style
const previousTextScale = root.getPropertyValue('--text-scale')
const previousTitleScale = root.getPropertyValue('--title-scale')
let harness: ReturnType<typeof createReactHarness>
afterEach(() => {
  harness?.cleanup()
  writeThemePreference(previousTheme)
  root.setProperty('--text-scale', previousTextScale)
  root.setProperty('--title-scale', previousTitleScale)
})
const noOp = () => {}
const noOpAsync = async () => {}
const words = {
  'en-US': {
    name: 'Design operations and accessibility working group',
    rules: 'Share the weekly agenda and post the notes, explaining the goals, accessibility review outcomes, owners, sign-off conditions, changes since the previous meeting, next steps, and every unresolved issue that needs a decision before the next cross-platform review.',
    description: 'Product design and accessibility reviews bring together research, design, engineering and testing to agree on platform coverage, document user feedback, record decisions, and define follow-up work for each release.',
  },
  'zh-CN': {
    name: '设计运营与无障碍体验跨平台工作协作群',
    rules: '每周评审前先把议程和方案发到群里，评审之后整理决定和待办，并同步给每位成员。记录里也需要列出各平台的测试范围、尚未解决的问题、下一步的负责人，以及下次会议前要核对的验收结果。',
    description: '这里是产品设计、无障碍体验和质量团队的共同工作空间，用于跨平台走查与交流。欢迎大家在同一处记录真实用户反馈、各设备的复现步骤，以及下一次回归测试需要覆盖的边界。',
  },
}

function textRects(element: HTMLElement) {
  const range = document.createRange()
  range.selectNodeContents(element)
  return [...range.getClientRects()].filter(rect => rect.width > 0)
}

it.each([
  ['light', 'en-US', 1.25], ['dark', 'en-US', 1.25],
  ['light', 'zh-CN', 1], ['dark', 'zh-CN', 1],
] as const)('%s %s keeps the title spaced, caps long summaries at two lines, and keeps the member add target', async (theme, locale, scale) => {
  await page.viewport(375, 720)
  expect(window.innerWidth).toBe(375)
  await i18n.changeLanguage(locale)
  writeThemePreference(theme)
  harness = createReactHarness()
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column;background:var(--bg);color:var(--fg)'
  root.setProperty('--text-scale', String(scale))
  root.setProperty('--title-scale', String(scale))
  harness.container.setAttribute('data-phone-shell', '')
  const { name, rules, description } = words[locale]
  const settingsState: GroupChatSettingsState = {
    settings: {
      id: 'q705-group', public_id: 7, creator_user_id: 'q705-owner',
      name, group_prompt: rules, description, my_role: 'member', can_manage: false, status: 'active',
      can_dissolve: false, can_archive_topic: false, default_agent_type: null, join_token: null, max_members: 100,
      allow_member_invite: false, invite_link_enabled: false, agent_join_approval: false,
      join_mode: 'approval', avatar_url: null, is_discoverable: false,
      agent_flood_threshold: null, agent_flood_threshold_effective: 5,
    },
    error: null, update: async () => true, setError: noOp, setAvatarUrl: noOp, reload: noOp,
  }
  await renderWithAppProviders(harness, <GroupMembersSection
    chat={chat({ id: 'q705-group', kind: 'group', name })} opening={++openings}
    settingsState={settingsState} snapshot={null} currentUserId="q705-user"
    onReload={noOpAsync} onClose={noOp} onSetNotificationLevel={noOpAsync} onTogglePinned={noOpAsync}
  />)
  const title = harness.container.querySelector<HTMLElement>('[data-testid="group-name-display"] span')!
  await until('the group title is laid out', () => title?.getBoundingClientRect().height > 0)
  const avatar = harness.container.querySelector('[data-testid="group-avatar"]')!.getBoundingClientRect()
  expect(avatar.width).toBe(64)
  expect(avatar.left + avatar.width / 2).toBeCloseTo(window.innerWidth / 2, 0)
  expect(title.getBoundingClientRect().top).toBeGreaterThan(avatar.bottom)
  expect(getComputedStyle(title).textAlign).toBe('center')
  const phase = import.meta.env.VITE_Q_CAPTURE
  if (phase && locale === 'en-US' && theme === 'light') await page.screenshot({ path: `__screenshots__/Q708-${locale}-${theme}-${phase}.png`, animations: 'disabled' })
  const titleLines = textRects(title)
  expect(titleLines.length).toBeGreaterThan(1)
  expect.soft(titleLines[1].top - titleLines[0].top, 'spacing between group name lines').toBeCloseTo(28 * scale)
  for (const [id, summary] of [['rules', rules], ['description', description]] as const) {
    const row = harness.container.querySelector<HTMLElement>(`[data-testid="group-settings-${id}"]`)!
    const value = [...row.querySelectorAll('span')].findLast(span => span.textContent === summary)!
    const box = value.getBoundingClientRect()
    const lines = textRects(value)
    const lineHeight = lines[1].top - lines[0].top
    expect.soft(lines.length, id).toBeGreaterThan(2)
    expect.soft(box.height, `${id} visible height`).toBeCloseTo(2 * lineHeight, 0)
    expect.soft(value.scrollHeight, `${id} hides the remainder`).toBeGreaterThan(value.clientHeight)
    const style = getComputedStyle(value)
    expect.soft(style.webkitLineClamp).toBe('2')
    expect.soft(style.textAlign, 'Chromium paints the clamp ellipsis for start-aligned text').toBe('start')
    expect.soft(style.overflowY).toBe('hidden')
  }
  const add = harness.container.querySelector<HTMLElement>('[data-testid="group-settings-members"] [data-group-add-menu]')!
  const hit = add.getBoundingClientRect()
  expect(hit.height).toBe(28)
  for (const y of [hit.top - 7, hit.bottom + 7]) {
    expect(add.contains(document.elementFromPoint(hit.x + hit.width / 2, y))).toBe(true)
  }
  await userEvent.click(add)
  await until('the member add menu opens', () => !!document.querySelector('[data-testid="group-add-members"]'))
  await userEvent.keyboard('{Escape}')
  await userEvent.click(harness.container.querySelector<HTMLElement>('[data-testid="group-settings-rules"]')!)
  await until('the full rules open on their own page', () => {
    const field = harness.container.querySelector<HTMLTextAreaElement>('[data-group-settings-page="rules"] textarea')
    return field?.value === rules || harness.container.querySelector('[data-group-settings-page="rules"]')?.textContent?.includes(rules) === true
  })
})

it('a short summary still takes just one line', async () => {
  await page.viewport(375, 720)
  root.setProperty('--text-scale', '1.25')
  harness = createReactHarness()
  await harness.render(<SettingsNavRow title="Group description" value="Notes" testId="short-summary" onClick={noOp} />)
  const value = [...harness.container.querySelectorAll<HTMLElement>('[data-testid="short-summary"] span')].findLast(span => span.textContent === 'Notes')!
  const rects = textRects(value)
  expect(rects).toHaveLength(1)
  expect(value.getBoundingClientRect().height).toBeLessThan(rects[0].height * 2)
  expect(value.scrollHeight).toBe(value.clientHeight)
})
