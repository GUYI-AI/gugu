import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileMetadata } from '@gugu/core/shared/fileResolver'

const mocks = vi.hoisted(() => ({ mark: vi.fn() }))
vi.mock('@/lib/fileStorage', () => ({ markFileStorage: mocks.mark }))
vi.mock('@/session/renderer/localization/locale-store', () => ({ translateSessionMessage: (key: string) => `copy:${key}` }))

const { hasNoCloudCopy, keepAction } = await import('@/components/chat/messageKeep')

const revision = { item_id: 'item', chat_id: 'chat', file_name: 'notes.txt', content_type: 'text/plain', size_bytes: 9, sha256: null }
const ready = (extra: Record<string, unknown>) => ({ status: 'ready', revision: { ...revision, ...extra } }) as unknown as FileMetadata
const t = ((key: string) => key) as never

beforeEach(() => { vi.resetAllMocks() })

describe('the message menu offers keep only for a file with a cloud copy', () => {
  it('a text document and a file kept on a device have none; an uploaded file has one', () => {
    expect(hasNoCloudCopy(ready({ source: 'live-document' }))).toBe(true)
    expect(hasNoCloudCopy(ready({ source: 'managed-object', host_device_id: 'device' }))).toBe(true)
    expect(hasNoCloudCopy(ready({ source: 'managed-object', sha256: 'ab'.repeat(32) }))).toBe(false)
    expect(hasNoCloudCopy({ status: 'pending', sha256: null })).toBe(false)
    expect(hasNoCloudCopy(undefined)).toBe(false)
    const message = { id: 'm', mine: true, live: true }
    expect(keepAction({ ...message, file_metadata: ready({ source: 'live-document' }) }, vi.fn(), vi.fn(), t)).toBeUndefined()
    expect(keepAction({ ...message, file_metadata: ready({ source: 'managed-object', sha256: 'ab'.repeat(32) }) }, vi.fn(), vi.fn(), t)).toBeTypeOf('function')
  })

  it('a refusal for a file with no cloud copy reads as its own short sentence', async () => {
    mocks.mark.mockRejectedValue(Object.assign(new Error('这个文件没有云端副本，不能设置保留时间'), { hint: 'file_storage_no_cloud_copy' }))
    const toast = vi.fn()
    keepAction({ id: 'm', mine: true, live: true }, vi.fn(), toast, t)!('temporary')
    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith('message.actions.keepFailed', 'error', 'copy:fileStorage.noCloudCopy'))
  })
})
