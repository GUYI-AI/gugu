import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { BotConnect, BotSettings } from '@/components/chat/BotPages'
import { GroupWebhookDetail } from '@/components/chat/GroupWebhookPages'
import type { BotActions } from '@/components/chat/useGroupBots'
import type { GroupWebhooksState } from '@/components/chat/useGroupWebhooks'
import type { MyBot } from '@/lib/groups/groupBots'
import type { GroupWebhook } from '@/lib/groups/groupWebhooks'
import { platform } from '@/platform'
import { clickElement, createReactHarness, renderWithAppProviders, typeInto } from '../../../../../../../tests/support/testHarness'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'

vi.mock('@gugu/core/cloud/config', async original => ({
  ...await original<object>(), getSupabaseUrl: () => 'https://example.invalid', getSupabaseAnonKey: () => 'fixture',
}))

vi.mock('@/hooks/useContactAliases', () => ({ useContactAliases: () => ({ left: 'Former teammate' }) }))

const bot: MyBot = {
  id: 'bot', name: 'Dot', origin: 'Studio', bio: 'Summarizes reviews', avatar: null,
  disabled: false, lastPolledAt: '2026-01-15T10:00:00Z', guguNumber: null, groups: [],
}
const hook: GroupWebhook = {
  id: 'hook', name: 'Build', token: 'sample', chatId: 'chat', createdBy: null, createdByName: null,
  createdAt: '2026-01-15T10:00:00Z', lastUsedAt: null, targetUserIds: ['left'], disabledAt: null,
}
const props = { head: () => null, bodyStyle: {}, onDeleted: vi.fn() }
const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const click = (id: string) => clickElement(byId(id)!)
const switchControl = () => document.querySelector<HTMLElement>('[role="switch"]')
let h: ReturnType<typeof createReactHarness>

beforeEach(async () => {
  h = createReactHarness()
  await page.viewport(390, 844)
})
afterEach(() => {
  h.cleanup()
  vi.clearAllMocks()
})

function botActions(changes: Partial<BotActions> = {}): BotActions {
  return { clearError: vi.fn(), rotate: vi.fn(), setDisabled: vi.fn(), setProfile: vi.fn(), setAvatar: vi.fn(), remove: vi.fn(), ...changes }
}

function webhookState(changes: Partial<GroupWebhooksState> = {}): GroupWebhooksState {
  return { hooks: [hook], error: null, create: vi.fn(), update: vi.fn(), setDisabled: vi.fn(), rotate: vi.fn(), remove: vi.fn(), ...changes }
}

function showBot(changes: Partial<BotActions>, onConnect = vi.fn()) {
  return renderWithAppProviders(h, <BotSettings {...props} bot={bot} actions={botActions(changes)} error={null} own
    title="Dot" subtitle={null} groups={null} onConnect={onConnect} />)
}

it('commits an edited name only after composition', async () => {
  const setDisabled = vi.fn(), setProfile = vi.fn()
  await showBot({ setDisabled, setProfile })
  await clickElement(switchControl()!)
  expect(setDisabled).toHaveBeenCalledExactlyOnceWith(bot, true)
  await click('integration-edit')
  const name = byId('group-bot-name') as HTMLInputElement
  expect(document.activeElement).toBe(name)
  await typeInto(name, '小点')
  await act(async () => { name.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true })) })
  expect(setProfile).not.toHaveBeenCalled()
  await act(async () => { name.blur() })
  expect(setProfile).toHaveBeenCalledExactlyOnceWith(bot, { display_name: '小点' })
  await click('integration-edit')
  expect(byId('group-bot-name')).toBeNull()
})

it('only shows the regenerated key during the first visit to the connection page', async () => {
  const rotate = vi.fn(async () => 'synthetic-key')
  const onConnect = vi.fn()
  await showBot({ rotate }, onConnect)
  await click('group-bot-reset')
  expect(rotate).not.toHaveBeenCalled()
  await click('group-bot-confirm')
  expect(rotate).toHaveBeenCalledExactlyOnceWith(bot)
  expect(onConnect).toHaveBeenCalledExactlyOnceWith(bot.id)
  const view = <BotConnect head={props.head} bodyStyle={{}} bot={bot} botId={bot.id} error={null} reread={vi.fn()} />
  await renderWithAppProviders(h, view)
  expect(byId('group-bot-key')!.textContent).toBe('synthetic-key')
  expect(byId('group-bot-instructions')!.textContent).toContain('synthetic-key')
  await h.render(null)
  await renderWithAppProviders(h, view)
  expect(byId('group-bot-key')).toBeNull()
  expect(byId('group-bot-instructions')!.textContent).not.toContain('synthetic-key')
})

it.each(['bot', 'webhook'])('keeps %s on screen when deletion is cancelled or refused', async kind => {
  const remove = vi.fn(async () => null)
  if (kind === 'bot') await showBot({ remove })
  else await h.render(<GroupWebhookDetail {...props} destination={{ agentName: 'Dot' }} webhookId={hook.id}
    webhooks={webhookState({ remove })} />)
  await click(`group-${kind}-delete`)
  const dialog = byId(`group-${kind}-delete-confirm`)!
  await clickElement(dialog.querySelector<HTMLElement>('[data-variant="secondary"]')!)
  expect(remove).not.toHaveBeenCalled()
  await click(`group-${kind}-delete`)
  await click(`group-${kind}-confirm`)
  expect(remove).toHaveBeenCalledOnce()
  expect(props.onDeleted).not.toHaveBeenCalled()
})

it('keeps a private destination fixed and copies only the current URL after a confirmed reset', async () => {
  const copy = vi.spyOn(platform, 'writeClipboardText').mockResolvedValue()
  const setDisabled = vi.fn(), rotate = vi.fn(async () => hook)
  const show = (item: GroupWebhook) => h.render(<GroupWebhookDetail {...props} destination={{ agentName: 'Dot' }} webhookId={item.id}
    webhooks={webhookState({ hooks: [item], setDisabled, rotate })} />)
  await show(hook)
  expect(byId('group-webhook-targets-edit')).toBeNull()
  expect(h.container.querySelector('details')!.open).toBe(false)
  await clickElement(switchControl()!)
  expect(setDisabled).toHaveBeenCalledExactlyOnceWith(hook, true)
  await click('group-webhook-reset')
  expect(rotate).not.toHaveBeenCalled()
  const reset = byId('group-webhook-reset-confirm')!
  await clickElement(reset.querySelector<HTMLElement>('[data-variant="secondary"]')!)
  expect(rotate).not.toHaveBeenCalled()
  await click('group-webhook-reset')
  await click('group-webhook-confirm')
  expect(rotate).toHaveBeenCalledExactlyOnceWith(hook)
  await show({ ...hook, token: 'replacement' })
  await click('group-webhook-copy')
  expect(copy).toHaveBeenCalledExactlyOnceWith(byId('group-webhook-url')!.textContent)
  expect(copy.mock.calls[0]![0]).toMatch(/\/replacement$/)
})

it('marks departed recipients, warns when none remain and keeps the picker available', async () => {
  await renderWithAppProviders(h, <GroupWebhookDetail {...props} destination={{ members: [] }} webhookId={hook.id}
    webhooks={webhookState()} />)
  expect(h.container.querySelector('[data-webhook-target="left"][data-left]')?.textContent).toContain('Former teammate')
  expect(byId('group-webhook-targets')!.querySelector('[role="alert"]')).not.toBeNull()
  await click('group-webhook-targets-edit')
  expect(byId('group-webhook-targets-picker')).not.toBeNull()
})
