import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { MessageFilePreviewPanel } from '@/components/chat/MessageFilePreviewPanel'
import { AuthContext } from '@/store/auth'
import { ChatStoreProvider } from '@/store/chatContext'
import { SelectionLineLayer } from '@renderer/features/sessions/annotations/selection-line'
import { sessionAnnotations } from '@renderer/features/sessions/annotations/session-annotations'
import { chat, chatStore, displayIdentity } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@renderer/lib/stores/app-state'
import '@/i18n/registerMessagingCatalog'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

it.each(['cite', 'send', 'agent', 'cancel', 'archived'])('a phone file selection stays native until %s in the title bar', async (action) => {
  await page.viewport(375, 700)
  const host = document.body.appendChild(document.createElement('div'))
  host.className = 'gugu-skin'
  host.style.cssText = 'position:fixed;inset:0'
  const root = createRoot(host)
  const conversation = { kind: 'chat', chatId: crypto.randomUUID() } as const
  const file = { name: 'notes.md', target: 'gugu-file://' + crypto.randomUUID() }
  const cite = vi.fn(), sendMessageToChat = vi.fn().mockResolvedValue('sent'), close = vi.fn()
  const user = { id: 'me', nickname: 'Me', email: 'fixture@example.invalid' }
  const agent = displayIdentity('agent', { type: 'agent', owner_user_id: 'me', display_name: 'Atlas' })
  const draft = sessionAnnotations.forConversation(conversation)
  const render = (archive = false) => act(async () => root.render(
    <AuthContext.Provider value={{ user, loading: false, logout: vi.fn(), updateUser: vi.fn(), status: 'authenticated' }}>
      <ChatStoreProvider value={chatStore({ sendMessageToChat,
        identitiesById: { agent: archive ? { ...agent, session_archived_at: '2026-04-01' } : agent, friend: displayIdentity('friend') },
        chats: [chat({ id: 'private', peer_user_id: 'agent' }), chat({ id: 'other', peer_user_id: 'friend' }), chat({ kind: 'group', id: 'group' })] })}>
        <MessageFilePreviewPanel mobile fill kind="markdown" content={'# Meeting notes\n\nDiscuss next Friday at 10.'}
          file={{ fileName: file.name, mimeType: 'text/markdown', sizeBytes: 44 }} loading={false} onClose={close}
          selectable={{ conversation, file, sends: true, cite }} />
        <SelectionLineLayer />
      </ChatStoreProvider>
    </AuthContext.Provider>))
  const button = (id: string) => host.querySelector<HTMLButtonElement>('[data-slot="pane-header"] [data-file-selection-action="'+id+'"]')
  const select = async (end: number) => {
    const text = document.createTreeWalker(host.querySelector('[data-file-cite] p')!, NodeFilter.SHOW_TEXT).nextNode()!
    await act(async () => {
      document.getSelection()!.setBaseAndExtent(text, 8, text, end)
      document.dispatchEvent(new Event('selectionchange'))
    })
  }
  try {
    await render()
    const body = host.querySelector('[data-file-selection]')!
    const top = body.getBoundingClientRect().top
    expect(button('cite')).toBeNull()
    await select(12)
    expect(button('cite')).not.toBeNull()
    expect(button('copy')).toBeNull()
    expect(document.querySelector('.gugu-selection-menu')).toBeNull()
    expect(body.getBoundingClientRect().top).toBe(top)
    await select(19)
    await act(async () => userEvent.click(button(action === 'cite' || action === 'send' ? action : 'agent')!))
    if (action === 'cite') {
      expect(cite).toHaveBeenCalledWith(expect.objectContaining({ quote: '', refs: [expect.objectContaining({ label: expect.stringContaining('notes.md') })] }))
      expect(close).toHaveBeenCalledOnce()
    } else if (action === 'send') {
      await until('comment editor', () => !!document.querySelector('[data-annotation-editor]'))
      expect(draft.items).toHaveLength(0)
      await act(async () => userEvent.keyboard('Check this{Enter}'))
      await until('saved', () => draft.items.length === 1)
      expect(draft.items[0]).toMatchObject({ file, places: [{ at: { lines: '3' } }], text: 'next Friday', annotation: 'Check this' })
    } else {
      await until('private target', () => !!document.querySelector('[data-pick-row="private"]'))
      expect(document.querySelectorAll('[data-pick-row]')).toHaveLength(1)
      await act(async () => userEvent.click(document.querySelector('[data-pick-row="private"]')!))
      await until('confirmation', () => !!document.querySelector('[data-testid="forward-send"]'))
      expect(document.querySelector('[data-testid="forward-preview"]')?.textContent).toContain('next Friday')
      expect(sendMessageToChat).not.toHaveBeenCalled()
      if (action === 'archived') {
        await render(true)
        expect(document.querySelector('[data-testid="forward-send"]')).toBeNull()
      } else {
        await act(async () => userEvent.click(document.querySelector('[data-testid="forward-' + (action === 'cancel' ? 'cancel' : 'send') + '"]')!))
      }
    }
    if (action === 'agent') expect(sendMessageToChat.mock.calls).toEqual([['private', 'next Friday']])
    else expect(sendMessageToChat).not.toHaveBeenCalled()
  } finally {
    draft.clear()
    document.getSelection()?.removeAllRanges()
    await act(async () => root.unmount())
    host.remove()
  }
})
