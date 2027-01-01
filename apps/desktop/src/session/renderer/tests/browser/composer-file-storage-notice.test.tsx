import type { Session } from '@supabase/supabase-js'
import { useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ChatMessageComposer, type ChatMessageComposerProps } from '@/components/chat/ChatMessageComposer'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import '@/i18n/registerMessagingCatalog'
import { publishRendererSession } from '@/lib/sessionPublication'
import { ChatStoreProvider } from '@/store/chatContext'
import '@renderer/index.css'
import '@/styles/tokens.css'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { chatStore } from '../../../../../../../tests/support/testHarness'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase', async original => {
  const real = await original<typeof import('@/lib/supabase')>()
  return { ...real, chatDb: { ...real.chatDb, rpc } }
})

vi.mock('@/lib/installationCapabilities', async original => ({ ...await original<object>(), useCapabilityAnswer: () => true }))

let root: Root, host: HTMLDivElement, chat = 0
const attach = vi.fn<NonNullable<ChatMessageComposerProps['onSendAttachments']>>(async () => {})
const submit = () => page.getByRole('button', { name: 'Send message', exact: true })
type Files = ReturnType<typeof chatStore>['draftAttachments']
/** The store keeps the picked files, as the app's does. */
function Composer({ chatId, isGroupChat }: { chatId: string; isGroupChat: boolean }) {
  const [draftAttachments, set] = useState<Files>({})
  const setDraftAttachments: ReturnType<typeof chatStore>['setDraftAttachments'] = (id, change) =>
    set(all => ({ ...all, [id]: (typeof change === 'function' ? change(all[id] ?? []) : change) as Files[string] }))
  return <LocalizationProvider><ChatStoreProvider value={chatStore({ draftWhispers: {}, identitiesById: {}, draftAttachments, setDraftAttachments })}>
    <ChatMessageComposer chatId={chatId} currentUserId="storage-owner" isGroupChat={isGroupChat} onSend={vi.fn(async () => {})} onSendAttachments={attach} />
  </ChatStoreProvider></LocalizationProvider>
}
async function mount(isGroupChat: boolean) {
  root.render(<Composer chatId={`storage-${++chat}`} isGroupChat={isGroupChat} />)
  await until('the file picker mounts', () => !!host.querySelector('input[type="file"]'))
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!, data = new DataTransfer()
  data.items.add(new File(['x'], 'notes.txt', { type: 'text/plain' }))
  input.files = data.files
  input.dispatchEvent(new Event('change', { bubbles: true }))
  await until('the file is attached', () => !!host.querySelector('[data-slot="composer-attachment"]'))
}
beforeEach(async () => {
  await page.viewport(1100, 750)
  setLocalePreference('en-US')
  publishRendererSession('SIGNED_IN', { user: { id: 'storage-owner' }, access_token: 'fixture-only' } as Session)
  vi.clearAllMocks()
  host = document.body.appendChild(document.createElement('div'))
  host.style.cssText = 'position:absolute;top:110px;width:700px'
  root = createRoot(host)
})
afterEach(() => { root.unmount(); host.remove(); publishRendererSession('SIGNED_OUT', null) })

it('sends an attachment to a group while the storage question gets no answer', async () => {
  rpc.mockReturnValue(new Promise(() => {}))
  await mount(true)
  await expect.element(page.getByText('Checking where this group stores files…')).toBeVisible()
  await expect.element(submit(), { timeout: 4_000 }).toBeEnabled()
  await submit().click()
  await until('the attachment is sent', () => attach.mock.calls.length === 1)
})

it('sends an attachment when the question fails, and says the answer is missing', async () => {
  rpc.mockResolvedValue({ data: null, error: { message: 'function not found' } })
  await mount(true)
  await expect.element(page.getByText('Couldn’t check where this group stores files')).toBeVisible()
  await submit().click()
  await until('the attachment is sent', () => attach.mock.calls.length === 1)
})

it('says that a team group keeps the file', async () => {
  rpc.mockResolvedValue({ data: true, error: null })
  await mount(true)
  await expect.element(page.getByText('Files will be saved to the team and count toward its storage.')).toBeVisible()
})

it('asks nothing about a private chat', async () => {
  await mount(false)
  await submit().click()
  await until('the attachment is sent', () => attach.mock.calls.length === 1)
  expect(rpc).not.toHaveBeenCalledWith('file_storage_required', expect.anything())
})
