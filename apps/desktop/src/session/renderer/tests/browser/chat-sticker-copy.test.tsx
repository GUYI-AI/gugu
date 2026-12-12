import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import type { Session } from '@supabase/supabase-js'
import type { ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import { MsgMoreMenu } from '@/components/chat/MsgMoreMenu'
import { AuthContext } from '@/store/auth'
import '@/i18n/registerMessagingCatalog'
import '@renderer/index.css'
import '@/styles/tokens.css'
import { publishRendererSession } from '@/lib/sessionPublication'
import '@/lib/replica' // Load the account-session listener before publishing the isolated fixture sign-in.
import { applyLocalePreference } from '@/i18n/runtime'
import { until } from '../../../../../../../tests/support/awaitCondition'

// These library fixtures do not spend credits; the separate description suite exercises the gateway boundary.
vi.mock('@/lib/voice/voice-access', async original => ({ ...await original<object>(), gatewayVoiceInvoke: vi.fn().mockRejectedValue(new Error('Synthetic library has no model ticket')) }))

const { rpc, original, authority } = vi.hoisted(() => ({ rpc: vi.fn(), original: vi.fn(), authority: vi.fn() }))
vi.mock('@/lib/supabase', async original => ({ ...await original<object>(), identityDb: {
  rpc: (op: string, args: Record<string, unknown>) => ({ abortSignal: (signal: AbortSignal) => rpc(op, args, signal) }),
} }))
vi.mock('@/lib/stickers/stickerWriteTransport', () => ({ stickerWriteDb: {
  rpc: (op: string, args: Record<string, unknown>) => ({ retry: () => ({ setHeader: () => ({ abortSignal: (signal: AbortSignal) => rpc(op, args, signal) }) }) }),
} }))
vi.mock('@/lib/attachmentBytes', () => ({ resolveAttachment: original }))
vi.mock('@/lib/fileAccess', () => ({ freshFileMetadata: authority }))

const anchor = { chatId: 'controlled-room', messageId: 'controlled-message' }
const source = { kind: 'item', itemId: 'controlled-raster' } as const
const attachment: ParsedAttachment = { kind: 'image', source, fileName: 'Cat from chat.png', mimeType: 'image/png', sizeBytes: 100 }
const overview = { count: 0, max_count: 240, bytes: 0, max_bytes: 25165824, duplicates: 0, favorites: 0, recent: 0, collections: [] }

const { notices } = vi.hoisted(() => ({ notices: vi.fn() }))
vi.mock('@/lib/notices', () => ({ notify: notices }))
function mount() {
  applyLocalePreference('en-US', false)
  const id = crypto.randomUUID()
  publishRendererSession('SIGNED_IN', { user: { id }, access_token: 'fixture-only' } as Session)
  const host = document.body.appendChild(document.createElement('div')), root = createRoot(host)
  root.render(<AuthContext.Provider value={{ user: { id, email: 'fixture@example.invalid', nickname: 'Fixture' }, loading: false, status: 'authenticated',
    updateUser() {}, async logout() { return { success: true } } }}>
    <MsgMoreMenu x={30} y={30} content="" hasHoverBar isRetracted={false} onClose={() => {}} onReact={() => {}}
      stickerSource={{ message: { id: anchor.messageId, chat_id: anchor.chatId, seq: 1, retracted_at: null }, media: attachment, streaming: false }} />
  </AuthContext.Provider>)
  return () => { root.unmount(); host.remove(); publishRendererSession('SIGNED_OUT', null) }
}
async function grants(change: boolean) {
  const canvas = new OffscreenCanvas(80, 40); canvas.getContext('2d')!.fillRect(0, 0, 60, 30)
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
  const revision = { chat_id: anchor.chatId, item_id: source.itemId, sha256: 'a'.repeat(64), size_bytes: bytes.length, file_name: attachment.fileName,
    content_type: 'image/png', source: 'managed-object' }
  let allowed = true
  authority.mockReset().mockImplementation(async () => allowed ? { status: 'ready', revision } : { status: 'expired' })
  original.mockReset().mockResolvedValue({ status: 'ready', revision, async *stream() { yield bytes; if (change) allowed = false }, dispose: async () => {} })
}
it('one click checks availability before reading the source on older servers', async () => {
  notices.mockClear(); original.mockClear(); authority.mockClear()
  rpc.mockReset().mockResolvedValue({ data: null, error: { code: 'PGRST202' } })
  const close = mount()
  try {
    await page.getByTestId('message-action-saveSticker').click()
    await until('availability error', () => notices.mock.calls.some(([note]) => /migration/.test(note.title)))
    expect(original).not.toHaveBeenCalled(); expect(authority).not.toHaveBeenCalled()
    expect(rpc.mock.calls.map(([op]) => op)).toEqual(['sticker_library_overview'])
  } finally { close() }
})
it('rechecks the message and item after reading; a revoked grant never writes', async () => {
  notices.mockClear(); await grants(true)
  rpc.mockReset().mockResolvedValue({ data: overview, error: null })
  const close = mount()
  try {
    await page.getByTestId('message-action-saveSticker').click()
    await until('source revoked', () => notices.mock.calls.some(([note]) => /no longer available/.test(note.title)))
    expect(authority.mock.calls.map(([ref]) => ref)).toEqual([{ message_id: anchor.messageId }, { item_id: source.itemId }, { message_id: anchor.messageId }, { item_id: source.itemId }])
    expect(original).toHaveBeenCalledOnce()
    expect(rpc.mock.calls.map(([op]) => op)).toEqual(['sticker_library_overview'])
  } finally { close() }
})
it.each(['imported', 'duplicate'])('saves directly (%s); Undo is only given for a new insertion', async outcome => {
  notices.mockClear(); await grants(false)
  let inserted = ''
  rpc.mockReset().mockImplementation((op, args) => {
    if (op === 'sticker_library_overview') return { data: overview, error: null }
    if (op === 'import_my_sticker_batch') {
      inserted = args.p_items[0].id
      return { data: [{ id: inserted, status: outcome, ...(outcome === 'duplicate' && { existing_id: crypto.randomUUID() }) }], error: null }
    }
    if (op === 'remove_my_sticker') return { data: 'ok', error: null }
    throw new Error('Unexpected RPC')
  })
  const close = mount()
  try {
    await page.getByTestId('message-action-saveSticker').click()
    await until('one acknowledgement', () => notices.mock.calls.length === 1)
    expect(document.querySelector('[role=dialog]')).toBeNull()
    const note = notices.mock.calls[0]![0]
    if (outcome === 'imported') {
      expect(note.action.label).toBe('Undo'); note.action.onClick()
      await until('undo acknowledged', () => notices.mock.calls.some(([n]) => n.title === 'Save undone'))
      expect(rpc.mock.calls.find(([op]) => op === 'remove_my_sticker')?.[1]).toEqual({ p_id: inserted, p_revision: 1 })
    } else { expect(note.action).toBeUndefined(); expect(note.title).toMatch(/Already/) }
  } finally { close() }
})
