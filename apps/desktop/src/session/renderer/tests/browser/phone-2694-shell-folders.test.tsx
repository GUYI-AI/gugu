import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ProjectsPage } from '@/mobile/agent-watch/ProjectsPage'
import { LocalizationProvider, getLocaleSnapshot, setLocalePreference } from '@/i18n'
import { retainDeviceSessions, updateDeviceSessions } from '@renderer/lib/remote-sessions/session-directory'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import type { Device } from '@gugu/core/shared/types/chat'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import '@renderer/index.css'

const { machine } = vi.hoisted(() => ({
  machine: {
    device_id: 'fixture-laptop', label: '测试电脑', hostname: 'fixture.local',
    platform: 'darwin', status: 'online', is_online: true,
    last_seen_at: '2026-01-10T08:00:00Z', capabilities: { terminals: [], runtimes: ['codex'] },
  } satisfies Device,
}))
vi.mock('@/store/devicesContext', async (original) => ({
  ...(await original<typeof import('@/store/devicesContext')>()),
  useDevicesStore: () => ({ devices: [machine], phones: [], loading: false, error: null, refresh: vi.fn() }),
}))
vi.mock('@gugu/core/cloud/config', async (original) => ({
  ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key',
}))

const previousLocale = getLocaleSnapshot().preference
let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => {
  retainDeviceSessions([])
  harness?.cleanup()
  setLocalePreference(previousLocale)
  document.documentElement.removeAttribute('data-theme')
})

it('keeps a zero-count pinned section ahead of populated phone folders', async () => {
  await page.viewport(348, 694)
  setLocalePreference('zh-CN')
  document.documentElement.dataset.theme = 'light'
  updateDeviceSessions(machine.device_id, {
    projects: [
      { id: 'folder', name: '样例项目', path: '/fixture/project' },
      { id: 'second-folder', name: '设计稿', path: '/fixture/design' },
    ],
    sessions: [{
      conversationId: 'fixture-session', projectId: 'folder', title: '验收记录',
      harness: 'codex', runtime: 'acp', supported: true,
      agentStatus: null, lastInteractedAt: '2026-01-10T08:00:00Z',
    }, {
      conversationId: 'fixture-design-session', projectId: 'second-folder', title: '逐屏对稿',
      harness: 'codex', runtime: 'acp', supported: true,
      agentStatus: null, lastInteractedAt: '2026-01-10T07:59:00Z',
    }],
    cached: false, loading: false, error: null,
  })
  harness = createReactHarness()
  harness.container.style.cssText = 'position:fixed;inset:0;background:var(--bg);display:flex'
  const open = vi.fn()
  await renderWithAppProviders(harness, <LocalizationProvider>
    <div data-phone-shell="" style={{ flex: 1, minWidth: 0, display: 'flex' }}>
      <ProjectsPage onOpenSession={open} onCreate={() => {}} scrollMemo={{ current: 0 }} />
    </div>
  </LocalizationProvider>, { contacts: { contacts: [] } })
  await until('the sample session is visible', () => !!document.querySelector('[data-session-id=fixture-session]'))
  const pinned = document.querySelector('[data-testid=agent-watch-pinned-section] .gg-aw-group-count')
  expect(pinned?.textContent).toBe('0')
  expect(harness.container.querySelectorAll('[data-testid=agent-watch-session-group][data-project-id]')).toHaveLength(2)
  const row = page.elementLocator(document.querySelector('[data-session-id=fixture-session]')!)
  await expect.element(row).toBeVisible()
  const slot = harness.container.querySelector('[data-session-id=fixture-session]')!
  const title = slot.querySelector('.gg-list-row-title')!
  expect(getComputedStyle(title).fontSize).toBe('15px')
  expect(getComputedStyle(title).lineHeight).toBe('20px')
  expect(slot.querySelector('.gg-list-row-leading > :first-child')?.getBoundingClientRect().width).toBe(36)
  const create = harness.container.querySelector('[data-testid=agent-watch-create-session] svg')!
  expect(getComputedStyle(create).color).toBe(getComputedStyle(title).color)
  expect(innerWidth).toBe(348)
  expect(innerHeight).toBe(694)
  if (import.meta.env.VITE_PHONE_2694_A_CAPTURE) await page.screenshot({
    path: `__screenshots__/phone-2694-a/F47-${innerWidth}x${innerHeight}.png`, animations: 'disabled',
  })
  await row.click()
  expect(open).toHaveBeenCalledExactlyOnceWith(machine.device_id, expect.objectContaining({ conversationId: 'fixture-session' }))
})
