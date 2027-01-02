// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GroupChatSettings } from '@gugu/core/shared/types/chat'
import { createReactHarness, typeInto } from '../../../support/testHarness'
import { ResourceUsage } from '@/components/usage/ResourceUsage'
import { GroupSettingsManagePage } from '@/components/chat/GroupSettingsManagePage'
import { followRendererSession } from '@/lib/replica'
import { link } from '@/lib/connection/link'
import { announceRoomChange } from '@/lib/roomChanges'
import { UI_EVENTS } from '@/lib/uiEvents'
import type { ResourceItem } from '@/lib/usage/resources'

const rpc = vi.hoisted(() => vi.fn())
const shell = vi.hoisted(() => ({ mobile: false }))
vi.mock('@/hooks/useMobileShell', () => ({ useMobileShell: () => shell.mobile, readMobileShell: () => shell.mobile }))
vi.mock('@/lib/appLinks', async (original) => ({ ...await original<object>(), canPurchaseHere: () => true }))
vi.mock('@/lib/supabase', async (original) => ({ ...await original<object>(), chatDb: { rpc } }))
vi.mock('@/components/chat/GroupAgentFloodSettings', () => ({ GroupAgentFloodSettings: () => null }))

const row = (overrides: Partial<ResourceItem> = {}): ResourceItem => ({
  key: 'agent_total', label: 'Agents', unit: 'count', used: 12, reserved: 0, limit: 15,
  shared: false, observe_only: false, overage: 0, resets_at: null, warning: false, message: null, ...overrides,
})
const answer = (items: ResourceItem[], group: string | null = null, expires: string | null = null) => ({
  data: { items, group_id: group, evaluated_at: '2032-07-08T12:00:00Z', expires_at: expires }, error: null,
})
let view: ReturnType<typeof createReactHarness>
const text = () => view.container.textContent
const render = (props: ComponentProps<typeof ResourceUsage> = {}) => view.render(createElement(ResourceUsage, props))

beforeEach(() => {
  rpc.mockReset()
  shell.mobile = false
  view = createReactHarness()
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  followRendererSession('SIGNED_IN', 'first')
})
afterEach(() => {
  view.cleanup()
  followRendererSession('SIGNED_OUT', null)
  vi.useRealTimers()
})

describe('resource usage', () => {
  it('keeps the amount left visible after a warning was claimed and excludes observed limits from blocking actions', async () => {
    rpc.mockResolvedValueOnce(answer([
      row({ shared: true, used: 6, reserved: 2, limit: 10 }),
      row({ shared: true, key: 'devices', used: 7, limit: 10 }),
      row({ shared: true, key: 'download_bytes', unit: 'bytes', used: 17, limit: 10, overage: 7, observe_only: true }),
    ]))
    await render({ scope: 'shared', caption: 'Shared', fullAction: 'Manage' })
    expect(text()).toContain('还剩 2。')
    expect(text()).not.toContain('还剩 3。')
    expect(text()).not.toContain('Manage')
    expect(text()).not.toContain('已有的不受影响')
  })

  it('offers the supplied action only at a blocking limit', async () => {
    rpc.mockResolvedValueOnce(answer([row({ shared: true, used: 15, message: 'Full' })]))
    await render({ scope: 'shared', caption: 'Shared', fullAction: 'Manage' })
    expect(text()).toContain('Manage')
    expect(text()).toContain('已有的不受影响')
    expect(text()).not.toContain('还剩 0')
  })

  it('accepts an empty action check when pooled usage is hidden', async () => {
    rpc.mockResolvedValueOnce(answer([]))
    await render({ keys: ['agent_total'] })
    expect(rpc).toHaveBeenCalledWith('resource_usage', { p_group: null, p_scope: 'all', p_claim: true, p_keys: ['agent_total'] })
    expect(view.container.childElementCount).toBe(0)
  })

  it('claims the server warning on the full view, and keeps a full-limit message on refresh', async () => {
    const full = row({ key: 'friends', used: 17, limit: 17, message: 'At capacity' })
    rpc.mockResolvedValueOnce(answer([row({ warning: true, message: 'Almost there' }), full]))
      .mockResolvedValueOnce(answer([row(), full]))
    await render()
    expect(rpc).toHaveBeenCalledWith('resource_usage', { p_group: null, p_scope: 'all', p_claim: true, p_keys: null })
    expect(view.container.querySelector('.gg-resource-grid [data-resource="agent_total"]')?.getAttribute('data-level')).toBe('near')
    expect(text()).toContain('Almost there')
    expect(text()).toContain('12 / 15')
    expect(view.container.querySelector('[role="dialog"]')).toBeNull()
    await act(async () => link.appReturned())
    expect(text()).not.toContain('Almost there')
    expect(text()).toContain('At capacity')
  })

  it('leaves out a meter the server sets no limit on, and draws it once it has one', async () => {
    const friends = (limit: number | null) => answer([row({ limit }), row({ key: 'friends', limit })])
    rpc.mockResolvedValueOnce(friends(null)).mockResolvedValueOnce(friends(30))
    await render({ overview: true })
    expect(view.container.querySelector('.gg-resource-grid')?.childElementCount).toBe(0)
    await act(async () => link.appReturned())
    expect(view.container.querySelector('.gg-resource-grid')?.childElementCount).toBe(2)
    expect(text()).toContain('12 / 30')
  })

  it('names a personal agent 智能体 and keeps the organization’s word for a pooled one', async () => {
    rpc.mockResolvedValueOnce(answer([row({ used: 3 })])).mockResolvedValueOnce(answer([row({ used: 3, shared: true })]))
    await render({ overview: true })
    expect(text()).toContain('智能体3 / 15含下属智能体和机器人，归档的不算')
    expect(text()).not.toContain('数字员工')
    await act(async () => link.appReturned())
    expect(text()).toContain('数字员工3 / 15含下属数字员工和机器人，归档的不算')
  })

  it('claims only the visible subset and separates overages, reservations and unlimited usage', async () => {
    const file = row({ key: 'file_bytes', unit: 'bytes', used: 413, limit: null })
    const download = row({ key: 'download_bytes', unit: 'bytes', used: 71, reserved: 7, limit: 68, observe_only: true,
      shared: true, overage: 3, message: '超出部分仅记录', resets_at: '2032-08-01T00:00:00Z' })
    rpc.mockResolvedValueOnce(answer([file, row()])).mockResolvedValueOnce(answer([download]))
    await render({ keys: ['file_bytes'], scope: 'personal' })
    expect(rpc).toHaveBeenLastCalledWith('resource_usage', { p_group: null, p_scope: 'personal', p_claim: true, p_keys: ['file_bytes'] })
    expect(text()).toContain('单文件上限不限')
    expect(text()).not.toContain('413 B')
    expect(view.container.querySelector('[data-resource="file_bytes"] progress')).toBeNull()
    expect(text()).not.toContain('数字员工')
    await render({ scope: 'shared' })
    expect(rpc).toHaveBeenLastCalledWith('resource_usage', { p_group: null, p_scope: 'shared', p_claim: true, p_keys: null })
    expect(text()).toContain('全队用量')
    expect(view.container.querySelector('[data-resource="download_bytes"]')?.getAttribute('data-level')).toBe('full')
    expect(text()).toContain('78 B / 68 B')
    expect(text()).toContain('预留的 7 B')
    expect(text()).toContain('已超出 3 B，可以继续下载，不扣费。')
    expect(text()).not.toContain('仅记录')
    expect(text()).toMatch(/不扣费。\d+月\d+日 \d+:\d+ 重置。/)
  })

  it.each([false, true])('uses server limits and links to storage without offering upgrades on a phone (%s)', async (mobile) => {
    shell.mobile = mobile
    const sample = answer([
      row({ used: 19 }),
      row({ key: 'storage_bytes', unit: 'bytes', used: 870, limit: 960 }),
      row({ key: 'groups_per_user', used: 0 }),
      row({ key: 'file_bytes', unit: 'bytes', used: 71, limit: 111 }),
      row({ key: 'cloud_computers', used: 0, limit: 0 }),
    ])
    rpc.mockResolvedValue({ ...sample, data: { ...sample.data, plan_label: 'Example',
      group_limits: { group_members: 27, group_bots: 6 },
      upgrade: { label: 'Custom', groups_label: 'Bigger', groups_per_user: 37, cloud_computers: 9 } } })
    await render({ overview: true })
    expect(text()?.includes('已用和上限')).toBe(!mobile)
    expect(text()).toContain('19 / 15')
    expect(text()).not.toContain('Example')
    expect(text()?.includes('比较版本')).toBe(!mobile)
    expect(text()).toContain('超出 4 个，已有的照常用')
    expect(text()).toContain('单个群最多 27 个成员（含智能体），机器人最多 6 个。')
    expect(text()).toContain('单个文件最大 111 B。')
    expect(text()).not.toContain('已存最大文件')
    expect(text()).toContain('未包含')
    // The cloud computer offer is worded by the app: the server's plan name is in one language.
    expect(text()).not.toContain('Custom')
    expect(text()?.includes('会员版可开 9 台')).toBe(!mobile)
    expect(text()?.includes('Bigger')).toBe(!mobile)
    expect(!!view.container.querySelector('a')).toBe(!mobile)
    const open = vi.fn()
    window.addEventListener(UI_EVENTS.openSettings, open)
    try {
      await act(async () => view.container.querySelector<HTMLButtonElement>('[data-resource="storage_bytes"] button')!.click())
      expect(open.mock.calls[0][0].detail.section).toBe('files')
    } finally { window.removeEventListener(UI_EVENTS.openSettings, open) }
  })

  it('ends an over-limit group line without a period when no upgrade follows it', async () => {
    shell.mobile = true
    rpc.mockResolvedValue(answer([row({ key: 'groups_per_user', used: 23, limit: 20 })]))
    await render({ overview: true })
    expect(view.container.querySelector('[data-resource="groups_per_user"] .gg-resource-note')?.textContent).toBe('超出 3 个，已有的照常用')
  })

  it('opens the payment sheet from a full group limit, since the section already sits under the subscription', async () => {
    shell.mobile = false
    const sample = answer([row({ key: 'groups_per_user', used: 20, limit: 20 })])
    rpc.mockResolvedValue({ ...sample, data: { ...sample.data, upgrade: { groups_label: 'Bigger', groups_per_user: 37 } } })
    await render({ overview: true })
    const upgrade = [...view.container.querySelectorAll('button')].find((button) => button.textContent === '升级 Bigger')
    const bought = vi.fn()
    window.addEventListener(UI_EVENTS.openPurchase, bought)
    try {
      await act(async () => upgrade!.click())
      expect(bought).toHaveBeenCalledOnce()
    } finally { window.removeEventListener(UI_EVENTS.openPurchase, bought) }
  })

  it('uses the displayed storage total and the provider action once in a shared warning', async () => {
    rpc.mockResolvedValueOnce(answer([row({ key: 'storage_bytes', unit: 'bytes', used: 142, reserved: 2, limit: 180,
      shared: true, warning: true, message: 'Unabridged warning', action: '请清理文件。' })]))
    await render({ scope: 'shared' })
    expect(text()).toContain('已用 144 B，上限 180 B。请清理文件。')
    expect(text()).not.toContain('Unabridged warning')
  })

  it('keeps personal storage guidance independent of organization administration', async () => {
    rpc.mockResolvedValueOnce(answer([row({ key: 'storage_bytes', unit: 'bytes', used: 71, limit: 71, message: '联系管理员' }),
      row({ key: 'download_bytes', unit: 'bytes', resets_at: '2032-08-01T00:00:00Z' })]))
    await render({ scope: 'personal' })
    expect(text()).toContain('存储已满，新文件传不上去。删掉一些文件后再传。')
    expect(text()).not.toContain('联系管理员')
    expect(text()).toContain('重置。')
  })

  it('does not expose the previous account after switching during a read', async () => {
    const pending = Promise.withResolvers<ReturnType<typeof answer>>()
    rpc.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(answer([row({ used: 2 })]))
    await render()
    expect(view.container.querySelector('[data-unknown]')).toBeTruthy()
    await act(async () => followRendererSession('SIGNED_IN', 'second'))
    await act(async () => pending.resolve(answer([row()])))
    expect(text()).toContain('2 / 15')
    expect(text()).not.toContain('12 / 15')
  })

  it('rejects missing limits and access failures, then retries the same scope', async () => {
    rpc.mockResolvedValueOnce(answer([row({ limit: undefined })]))
      .mockResolvedValueOnce({ error: { code: '42501', message: 'denied' } })
      .mockResolvedValueOnce(answer([row()]))
    await render()
    for (let i = 0; i < 2; i++) {
      expect(text()).toContain('无法加载用量')
      expect(text()).not.toContain('不限')
      await act(async () => view.container.querySelector('button')!.click())
    }
    expect(text()).toContain('12 / 15')
  })

  it('refreshes at the server expiry and reset without relying on the device clock', async () => {
    vi.useFakeTimers()
    rpc.mockResolvedValueOnce(answer([row()], null, '2032-07-08T12:00:04Z'))
      .mockResolvedValueOnce(answer([row({ resets_at: '2032-07-08T12:00:03Z' })]))
      .mockResolvedValueOnce(answer([row({ used: 0 })]))
    await render()
    await act(async () => vi.advanceTimersByTimeAsync(4_000))
    expect(rpc).toHaveBeenCalledTimes(2)
    await act(async () => vi.advanceTimersByTimeAsync(3_000))
    expect(text()).toContain('0 / 15')
  })

  it('reads this group on roster changes and after editing its initially unset member limit', async () => {
    const settings = { max_members: 2_147_483_647, join_mode: 'open' } as GroupChatSettings
    const onUpdate = vi.fn(async () => true)
    let atCap = false
    rpc.mockImplementation(async (_name: string, { p_keys }: { p_keys: string[] }) => answer(p_keys.map(key =>
      row({ key, used: key === 'group_members' ? 12 : 2, limit: atCap ? 12 : null,
        message: atCap && key === 'group_members' ? '群已满（12/12）。移除成员，或调高成员上限。' : null })), 'room'))
    await view.render(createElement(GroupSettingsManagePage, { chatId: 'room', settings, totalMembers: 12, onUpdate,
      webhookCount: null, onOpenWebhooks: vi.fn() }))
    expect(rpc).toHaveBeenCalledWith('resource_usage', { p_group: 'room', p_scope: 'all', p_claim: true, p_keys: ['group_members'] })
    const input = view.container.querySelector<HTMLInputElement>('input[type="number"]')!
    expect(input.value).toBe('')
    expect(input.placeholder).toBe('不限')
    atCap = true
    await act(async () => announceRoomChange('first', 'room', 'roster', 2))
    expect(text()).toContain('群已满（12/12）')
    expect(view.container.querySelector('[data-resource="group_members"]')).toBeNull()
    expect(text()).toContain('2 / 12')
    atCap = false
    input.focus()
    await typeInto(input, '19')
    await act(async () => input.blur())
    expect(onUpdate).toHaveBeenCalledWith({ max_members: 19 })
    expect(text()).not.toContain('群已满')
  })
})
