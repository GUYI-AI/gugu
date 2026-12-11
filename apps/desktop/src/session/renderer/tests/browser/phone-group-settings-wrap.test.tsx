import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { GroupMembersSection } from '@/components/chat/GroupMembersSection'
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
    rules: 'Share the weekly agenda and post the notes.',
    description: 'Product design and accessibility reviews.',
  },
  'zh-CN': {
    name: '设计运营与无障碍体验跨平台工作协作群',
    rules: '每周评审前先把议程和方案发到群里，评审之后整理决定和待办，并同步给每位成员。',
    description: '这里是产品设计、无障碍体验和质量团队的共同工作空间，用于跨平台走查与交流。',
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
] as const)('%s %s keeps the group title spaced and both summaries readable', async (theme, locale, scale) => {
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
    chat={chat({ id: 'q705-group', kind: 'group', name })}
    settingsState={settingsState} snapshot={null} currentUserId="q705-user"
    onReload={noOpAsync} onClose={noOp} onSetNotificationLevel={noOpAsync} onTogglePinned={noOpAsync}
  />)
  const title = harness.container.querySelector<HTMLElement>('[data-testid="group-name-display"] span')!
  await until('the group title is laid out', () => title?.getBoundingClientRect().height > 0)
  const phase = import.meta.env.VITE_Q_CAPTURE
  if (phase) await page.screenshot({ path: `__screenshots__/Q705-${locale}-${theme}-${phase}.png`, animations: 'disabled' })
  const titleLines = textRects(title)
  expect(titleLines.length).toBeGreaterThan(1)
  expect.soft(titleLines[1].top - titleLines[0].top, 'spacing between group name lines').toBeCloseTo(28 * scale)
  for (const [id, summary] of [['rules', rules], ['description', description]] as const) {
    const row = harness.container.querySelector<HTMLElement>(`[data-testid="group-settings-${id}"]`)!
    const value = [...row.querySelectorAll('span')].findLast(span => span.textContent === summary)!
    const box = value.getBoundingClientRect()
    const lines = textRects(value)
    expect.soft(lines.length, id).toBeGreaterThan(1)
    expect.soft(Math.max(...lines.map(line => line.right)) - box.right, `${id} text beyond its summary box`).toBeLessThanOrEqual(1)
    expect.soft(box.right).toBeLessThanOrEqual(375)
  }
})
