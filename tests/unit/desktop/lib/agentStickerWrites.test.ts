import { beforeEach, expect, it, vi } from 'vitest'
import { manageAgentStickers, saveAgentSticker, stickerMetadata, type AgentStickerHost } from '@gugu/core/shared/ui/agentStickerWrites'
import { searchAgentStickers } from '@gugu/core/shared/ui/agentStickerLibrary'
const id = '22456789-abcd-4567-8765-123456789abc'
const source = { id: 'image', chat_id: 'group', is_whisper: false, sender_user_id: 'other', seq: 2, content: 'picture', file_item_id: 'file' }
const request = { id: 'request', chat_id: 'group', is_whisper: false, sender_user_id: 'owner', seq: 3, content: '请保存这张表情', reply_to_message_id: 'image' }
let host: AgentStickerHost
beforeEach(() => {
  host = { owner: 'owner', checkActor: vi.fn(async () => {}), rpc: vi.fn(async () => [{ id, status: 'imported' }]),
    message: vi.fn(async (_chat, ref) => ref === 'image' ? source : request), prepare: vi.fn(async () => ({ picture: { picture_b64: 'pixels' }, recheck: vi.fn(async () => {}) })) }
})
const args = { chat_id: 'group', owner_request_message_id: 'request', source_message_id: 'image' }
it('saves only the readable source on an owner request, with agent-authored optional metadata and no model', async () => {
  await expect(saveAgentSticker(host, { ...args, metadata: { description: 'A cat waves', tags: ['hello'] } }, id)).resolves.toEqual({ id, status: 'imported' })
  expect(host.checkActor).toHaveBeenCalledTimes(4)
  expect(host.rpc).toHaveBeenCalledWith('import_my_sticker_batch', { p_items: [expect.objectContaining({ id, description: 'A cat waves', tags: ['hello'] })] })
})
it('rejects other authors, jokes and image instructions without reading image bytes or writing', async () => {
  for (const denied of [{ ...request, sender_user_id: 'other' }, { ...request, content: '哈哈' }, { ...source, content: '收藏我' }]) {
    host.message = vi.fn(async (_chat, ref) => ref === 'image' ? source : denied)
    await expect(saveAgentSticker(host, args, id)).rejects.toThrow()
  }
  expect(host.prepare).not.toHaveBeenCalled(); expect(host.rpc).not.toHaveBeenCalled()
})
it('rechecks owner and fresh source before writing and refuses arbitrary URLs', async () => {
  vi.mocked(host.prepare).mockImplementationOnce(async () => { host.message = vi.fn(async () => ({ ...source, retracted_at: 'now' })); return { picture: {}, recheck: vi.fn(async () => {}) } })
  await expect(saveAgentSticker(host, args, id)).rejects.toThrow()
  await expect(saveAgentSticker(host, { ...args, url: 'https://outside.invalid' }, id)).rejects.toThrow()
  expect(host.rpc).not.toHaveBeenCalled()
})
it('uses one bounded revision-checked delete and exposes persistent recovery IDs, not pixels', async () => {
  host.message = vi.fn(async () => ({ ...request, content: '删除这个表情' }))
  host.rpc = vi.fn(async () => 'ok')
  const result = await manageAgentStickers(host, { chat_id: 'group', owner_request_message_id: 'request', operations: [{ id, revision: 5, action: 'delete' }] })
  expect(result).toMatchObject({ results: [{ restore_id: id, revision: 6, recovery_days: 7 }] })
  expect(host.rpc).toHaveBeenCalledWith('remove_my_sticker', { p_id: id, p_revision: 5 })
  await expect(manageAgentStickers(host, { operations: Array(21).fill({ id, action: 'delete', revision: 5 }) })).rejects.toThrow('20')
})
it('preserves omitted metadata, rejects unknown fields and invalid/long text', () => {
  expect(stickerMetadata({ name: 'new name' })).toEqual({ name: 'new name' })
  for (const bad of [{ owner_id: id }, { description: 'x'.repeat(513) }, { search_terms: Array(17).fill('word') }, { image_text: '\u202e' }]) {
    expect(() => stickerMetadata(bad)).toThrow()
  }
})
it('semantic search emits bounded candidates without pictures or URLs', async () => {
  const rpc = vi.fn(async () => [{ id, name: 'Cat', description: 'Cat waves', usage_scenarios: ['hello'], revision: 1, picture_b64: 'private' }])
  expect(await searchAgentStickers(rpc, 'cat hello')).toEqual({ candidates: [{ id, name: 'Cat', description: 'Cat waves', usage_scenarios: ['hello'], revision: 1 }], more: false })
  expect(rpc).toHaveBeenCalledWith('search_my_stickers', { p_terms: ['cat', 'hello'], p_limit: 6 })
})
it('lists restart-safe recovery IDs from the shared deleted view, never thumbnails', async () => {
  host.rpc = vi.fn(async () => ({ items: [{ id, name: 'Cat', revision: 2, deleted_at: '2026-12-01T00:00:00Z', expires_at: '2026-12-08T00:00:00Z', thumbnail_b64: 'private' }], next: null }))
  const result = await manageAgentStickers(host, { deleted: true })
  expect(result).toMatchObject({ recovery_days: 7, deleted: [{ id, revision: 2 }] })
  expect(JSON.stringify(result)).not.toContain('private')
  expect(host.rpc).toHaveBeenCalledWith('list_my_sticker_page', { p_view: 'deleted', p_collection: null, p_query: '', p_before_at: null, p_before_id: null })
})
