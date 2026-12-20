// A file over a size limit is told that limit, as the server names it (limit_bytes), never a number the client assumes.
import { expect, it, vi } from 'vitest'
import { AttachmentsError, attachmentSizeLimit, declareAttachment, type AttachmentsEndpoint } from '@gugu/core/cloud/attachmentsApi'
import { chatSendFailureReason } from '@/components/chat/chatSendFailureNotice'
import { i18n } from '@/i18n/runtime'

const t = i18n.getFixedT(null, 'messaging') as unknown as Parameters<typeof chatSendFailureReason>[1]
const over = (limit?: number) => new AttachmentsError('upload', 413, 'too_large', 'File exceeds configured upload size of 268435456 bytes',
  undefined, undefined, undefined, limit)

it('a refused send names the limit the server gave, and says only that it was too large when none was given', () => {
  expect(chatSendFailureReason(over(268435456), t)).toBe('文件超过上限 256 MB，请缩小后重新发送')
  expect(chatSendFailureReason(over(), t)).toBe(t('composer.failureReason.tooLarge'))
  expect(attachmentSizeLimit(over(1024 ** 3))).toBe('1 GB')
  // Rounded down, never up: just under 256 MB is not said to be 256 MB.
  expect(attachmentSizeLimit(over(268435456 - 1))).toBe('255.9 MB')
  expect(attachmentSizeLimit(over(1.55 * 1024 ** 3))).toBe('1.5 GB')
  expect(attachmentSizeLimit(new AttachmentsError('upload', 409, 'conflict', 'x'))).toBeNull()
})

it('reads limit_bytes from the server\'s 413; a plan smaller than the file names no limit (its max_bytes is no product limit)', async () => {
  const refused = vi.fn<typeof globalThis.fetch>(async () => Response.json(
    { error: 'too_large', message: 'File exceeds configured upload size of 268435456 bytes', limit_bytes: 268435456 }, { status: 413 }))
  const endpoint = (fetch: typeof globalThis.fetch): AttachmentsEndpoint => ({ supabaseUrl: 'https://signer.invalid', anonKey: 'k', token: 't', fetch })
  const file = { bytes: new Uint8Array(8), name: 'big.bin', contentType: 'application/octet-stream', sha256: 'a'.repeat(64) }
  const scope = { chat_id: 'chat', as: 'me', request_id: 'r' }
  await expect(declareAttachment(endpoint(refused), file, scope)).rejects.toMatchObject({ status: 413, code: 'too_large', limitBytes: 268435456 })
  const small = vi.fn<typeof globalThis.fetch>(async () => Response.json({ url: 'https://storage.invalid/o', fields: {}, max_bytes: 4, staging_key: 'staging/me/x' }))
  const local = await declareAttachment(endpoint(small), file, scope).catch((error: unknown) => error)
  expect(local).toMatchObject({ status: 413, code: 'too_large' })
  expect(attachmentSizeLimit(local)).toBeNull()
})
