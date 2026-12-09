import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import type { Session } from '@supabase/supabase-js'
import type { ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import { useMessageStickerImport } from '@/components/chat/sticker-library/useMessageStickerImport'
import { Button } from '@/components/ui/Button'
import { publishRendererSession } from '@/lib/sessionPublication'
import '@/lib/replica' // Load the account-session listener before publishing the isolated fixture sign-in.
import { mayCopyChatSticker } from '@/lib/stickers/stickerLibraryModels'
import { applyLocalePreference } from '@/i18n/runtime'
import { until } from '../../../../../../../tests/support/awaitCondition'

const { rpc, original, authority } = vi.hoisted(() => ({ rpc: vi.fn(), original: vi.fn(), authority: vi.fn() }))
vi.mock('@/lib/supabase', () => ({ identityDb: {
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

function CopyAction({ ownerId, flag }: { ownerId: string; flag?: string }) {
  const action = useMessageStickerImport(ownerId, anchor, attachment, mayCopyChatSticker(flag, { seq: 1, retracted_at: null }, false))
  return <>
    {action.onSaveSticker && <Button onClick={action.onSaveSticker}>Review chat image</Button>}
    {action.dialog}
  </>
}

function mount(flag?: string) {
  applyLocalePreference('en-US', false)
  const ownerId = crypto.randomUUID()
  publishRendererSession('SIGNED_IN', { user: { id: ownerId }, access_token: 'fixture-only' } as Session)
  const holder = document.body.appendChild(document.createElement('div'))
  const style = document.head.appendChild(document.createElement('style'))
  style.textContent = `
    [data-slot=dialog-viewport] { position:fixed; inset:0; display:grid; place-items:center; pointer-events:none; }
    [data-slot=dialog-popup] { max-width:460px; pointer-events:auto; background:#fff; padding:12px; }
    [data-slot=dialog-backdrop] { position:fixed; inset:0; }
  `
  const root = createRoot(holder)
  root.render(<CopyAction ownerId={ownerId} flag={flag} />)
  return () => {
    root.unmount()
    holder.remove()
    style.remove()
    publishRendererSession('SIGNED_OUT', null)
  }
}

it('uses the rollout opt-in and does not even fetch original bytes on an unavailable gallery backend', async () => {
  authority.mockReset()
  original.mockReset()
  rpc.mockReset().mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'not installed' } })
  const close = mount('1')
  try {
    await page.getByRole('button', { name: 'Review chat image' }).click()
    try {
      await expect.poll(() => document.body.textContent, { timeout: 6000 }).toMatch(/needs the sticker-library migration/i)
    } catch (error) {
      throw new Error(`Unsupported-backend UI: ${document.body.textContent?.trim()} (RPCs: ${rpc.mock.calls.map(([name]) => name)})`, { cause: error })
    }
    expect(authority).not.toHaveBeenCalled()
    expect(original).not.toHaveBeenCalled()
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(['sticker_library_overview'])
  } finally { close() }
})

it('through the actual opt-in dialog reads granted refs and refuses upload after authorization goes away', async () => {
  authority.mockReset()
  original.mockReset()
  rpc.mockReset().mockImplementation(async name => name === 'sticker_library_overview'
    ? { data: overview, error: null } : { data: null, error: { code: 'unexpected', message: 'write should not run' } })
  const canvas = new OffscreenCanvas(80, 40)
  canvas.getContext('2d')!.fillRect(0, 0, 60, 30)
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
  const revision = { chat_id: anchor.chatId, item_id: source.itemId, sha256: 'single-fixture-version', size_bytes: bytes.length,
    file_name: attachment.fileName, content_type: 'image/png', source: 'managed-object' }
  let visible = true
  authority.mockImplementation(async (ref: { message_id?: string }) => !visible && ref.message_id
    ? { status: 'gone', sha256: null } : { status: 'ready', revision })
  original.mockResolvedValue({ status: 'ready', revision,
    async *stream() { yield bytes }, dispose: async () => undefined,
  })
  const close = mount('1')
  try {
    await page.getByRole('button', { name: 'Review chat image' }).click()
    try {
      await expect.poll(() => document.querySelector<HTMLImageElement>('[data-slot=dialog-popup] img')?.naturalWidth ?? 0,
        { timeout: 6000 }).toBeGreaterThan(0)
    } catch (error) {
      throw new Error(`Granted-source UI: ${document.body.textContent?.trim()} (RPCs: ${rpc.mock.calls.map(([name]) => name)}, ACL: ${authority.mock.calls.length})`, { cause: error })
    }
    expect(authority.mock.calls.map(([ref]) => ref)).toEqual([{ message_id: anchor.messageId }, { item_id: source.itemId }])
    expect(original).toHaveBeenCalledOnce()
    expect(rpc.mock.calls.some(([name]) => name === 'import_my_sticker_batch')).toBe(false)
    visible = false
    await page.getByRole('button', { name: 'Upload 1 image', exact: true }).click()
    await until('the same message is newly refused, not silently added', () => !!document.body.textContent?.includes('no longer available to copy'))
    expect(authority.mock.calls.map(([ref]) => ref)).toEqual([
      { message_id: anchor.messageId }, { item_id: source.itemId }, { message_id: anchor.messageId }, { item_id: source.itemId },
    ])
    expect(rpc.mock.calls.some(([name]) => name === 'import_my_sticker_batch')).toBe(false)
    expect(document.querySelector('[data-slot=dialog-popup] img')).toBeNull()
  } finally { close() }
})
