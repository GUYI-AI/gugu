import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { ChatAreaPanel } from '@/components/ChatAreaPanel'
import { ChatSlotScope } from '@/components/chat/ChatSlotScope'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { ChatStoreProvider, useChatStore, useTextDraftStore, useDraftMentionsStore, useDraftAttachmentsStore } from '@/store/chatContext'
import { chat, createReactHarness, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { chatWindowStub } from '../../../../../../../tests/support/chatWindowStub'
import { readComposer } from '../../../../../../../tests/support/composerEditor'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@renderer/index.css'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'

vi.mock('@/lib/chat', async read => ({ ...await read<object>(), ...await import('../../../../../../../tests/support/contactsChatServiceTestDouble') }))
vi.mock('@/lib/topics', async read => ({ ...await read<object>(), topicService: { listTopicsOfChat: async () => [] } }))
vi.mock('@/hooks/useRoomCollab', async read => ({ ...await read<object>(), useRoomCollab: () => ({
  snapshot, error: null, reload: vi.fn(), authorityRevision: 0,
}) }))
const preview = vi.hoisted(() => vi.fn(async () => ({ data: {
  directed: false, everyone: false, everyoneAccepted: false, recipientIds: [],
  activeIds: [], agentIds: [], rawActiveCount: 0, blockedCount: 0,
}, error: null })))
vi.mock('@/lib/supabase', async read => {
  const actual = await read<typeof import('@/lib/supabase')>()
  return { ...actual, chatDb: new Proxy(actual.chatDb, { get: (target, key, receiver) =>
    key === 'rpc' ? (...args: Parameters<typeof target.rpc>) => args[0] === 'preview_message_notifications' ? preview() : target.rpc(...args)
      : Reflect.get(target, key, receiver) }) }
})
const group = chat({ id: 'one-room', kind: 'group', name: 'One group' })
const snapshot = {
  scheduler: { chat_id: group.id, paused: false, queue_count: 0, blocked_count: 0, summary: null, updated_at: '' },
  humans: [{ id: 'user-1', role: 'owner', type: 'human', account_status: null }], agents: [], sessions: [],
}
let harness: ReturnType<typeof createReactHarness>
afterEach(() => { harness.cleanup(); preview.mockClear() })
function Panels({ hidden }: { hidden: boolean }) {
  const value = { ...useChatStore(), ...useTextDraftStore(), ...useDraftMentionsStore(), ...useDraftAttachmentsStore() }
  return <ChatStoreProvider value={value}>
    <div id="primary" style={{ display: 'flex', flexDirection: 'column', flex: 1 }}>
      <ChatSlotScope chatId={group.id}><ChatAreaPanel viewportKey={'chat:' + group.id} /></ChatSlotScope>
    </div>
    <div id="secondary" style={{ display: hidden ? 'none' : 'flex', flexDirection: 'column', flex: 1 }}>
      <ChatAreaPanel viewportKey="app-conversation:fixture" chatId={group.id} hidden={hidden} />
    </div>
  </ChatStoreProvider>
}
it.each(['different', 'same', 'trimmed', 'prefix'])('leaves a separately written group draft intact, %s', async kind => {
  const hidden = false
  const other = kind === 'different' ? 'other words' : kind === 'prefix' ? 'planet report' : kind === 'trimmed' ? '  plan  ' : 'plan'
  await page.viewport(1240, 780)
  setLocalePreference('en-US')
  harness = createReactHarness()
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:row'
  const state = chatWindowStub()
  const sends: { text: string; id?: string }[] = []
  const sendMessage = async (text: string, opts?: { clientMessageId?: string }) => {
    sends.push({ text, id: opts?.clientMessageId })
    return undefined
  }
  state.write(group.id, () => [message({ id: 'message', chat_id: group.id, sender_user_id: 'user-1', content: 'Recent message' })])
  await renderWithAppProviders(harness, <LocalizationProvider><Panels hidden={hidden} /></LocalizationProvider>, {
    contacts: {}, auth: { id: 'user-1', avatarUrl: undefined },
    chat: { ...state, activeChat: group, activeChatId: group.id, chats: [group],
      conversations: { ...state.conversations, actions: (...args) => ({ ...state.conversations.actions(...args), sendMessage }) } },
  })
  const field = (id: string) => document.querySelector<HTMLElement>('#' + id + ' [data-testid=chat-composer]')!
  await until('both editors present', () => !!field('primary') && !!field('secondary'))
  const texts = () => [readComposer(field('primary')), readComposer(field('secondary'))]
  await userEvent.click(field('secondary'))
  await userEvent.keyboard(other)
  expect(texts()[1]).toBe(other)
  await userEvent.click(field('primary'))
  await userEvent.keyboard('plan')
  const atSubmit = texts()
  expect(atSubmit).toEqual(['plan', other])
  const button = () => document.querySelector<HTMLButtonElement>('#primary [data-slot=composer-bar] button[aria-label="Send message"]')!
  const idle = () => document.querySelector('#primary [data-chat-composer-host]')?.getAttribute('data-sending') === 'false'
  await userEvent.click(button())
  await until('sent once and settled', () => sends.length === 1 && idle())
  const after = texts()
  const disabled = button().disabled
  expect(preview).toHaveBeenCalled()
  expect(sends.map(item => item.text)).toEqual(['plan'])
  expect(after[1]).toBe(other.trim() === 'plan' ? '' : other)
  expect(after[0]).toBe('')
  expect(disabled).toBe(true)
})
