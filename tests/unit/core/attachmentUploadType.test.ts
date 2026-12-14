// @@@upload-type: an upload's declared type is decided in one place — what the caller declared, else what its name says.
import { expect, it, vi } from 'vitest'
import {
  declareAttachment,
  placeAttachment,
  sendAttachments,
  withUploadedAttachment,
  type AttachmentsEndpoint,
  type AttachmentUploadTransport,
} from '../../../packages/core/src/cloud/attachmentsApi'

const bytes = new Uint8Array([1, 2, 3, 4, 5])
const scope = { chat_id: 'chat', as: 'fixture', request_id: 'permit-a' }
const plan = { url: 'https://storage.invalid/object', fields: {}, max_bytes: 32, method: 'PUT', staging_key: 'direct/fixture/permit-a' }

function endpointFixture() {
  const operations: Array<{ name: string; body: Record<string, unknown> }> = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const name = new URL(String(input)).pathname.split('/').at(-1) ?? ''
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>
    operations.push({ name, body })
    if (name === 'upload') return Response.json(plan)
    if (name === 'place') return Response.json({ item: { id: 'item' } })
    return Response.json({ messages: (body.files as unknown[]).map(() => ({ id: 'message' })) })
  })
  const upload = vi.fn<AttachmentUploadTransport>().mockResolvedValue({ status: 200 })
  const endpoint: AttachmentsEndpoint = { supabaseUrl: 'https://signer.invalid', anonKey: 'fixture', token: 'fixture', fetch, upload }
  return { endpoint, operations, upload }
}

it.each([
  ['a device uploading a video it keeps (declared bytes)', 'clip.mp4', 'application/octet-stream', 'video/mp4'],
  ['nothing declared', 'clip.mp4', '', 'video/mp4'],
  ['a specific declared type', 'clip.mp4', 'video/quicktime', 'video/quicktime'],
  ['a name that says nothing', 'recording', 'application/octet-stream', 'application/octet-stream'],
])('an upload is planned with its type: %s', async (_case, name, contentType, planned) => {
  const f = endpointFixture()
  await withUploadedAttachment(f.endpoint, { bytes, name, contentType, sha256: 'a'.repeat(64) }, scope, async key => key)
  expect(f.operations[0]).toMatchObject({ name: 'upload', body: { content_type: planned } })
})

it('a declared send is planned with the type its name says', async () => {
  const f = endpointFixture()
  await declareAttachment(f.endpoint, { bytes, name: 'clip.mp4', contentType: 'application/octet-stream', sha256: 'a'.repeat(64) }, scope)
  expect(f.operations[0]).toMatchObject({ name: 'upload', body: { content_type: 'video/mp4' } })
})

it('a commit or place row that names a new file is typed by it, declared or not; a forward and a nameless replacement are sent as they are', async () => {
  const f = endpointFixture()
  await sendAttachments(f.endpoint, 'commit', [{ message_id: 'm', staging_key: 'k', chat_id: 'chat', sender_user_id: 'u', file_name: 'clip.mp4', content_type: 'application/octet-stream' }])
  await sendAttachments(f.endpoint, 'forward', [{ message_id: 'm', file_name: 'clip.mp4' }])
  await placeAttachment(f.endpoint, { staging_key: 'k', chat_id: 'chat', file_name: 'notes.md', content_type: '' })
  await placeAttachment(f.endpoint, { staging_key: 'k', chat_id: 'chat', file_name: 'clip.mp4' })
  await placeAttachment(f.endpoint, { staging_key: 'k', item_id: 'item', content_type: 'application/octet-stream' })
  expect(f.operations.map(({ body }) => (body.files as Record<string, unknown>[] | undefined)?.[0] ?? body)).toEqual([
    expect.objectContaining({ content_type: 'video/mp4' }),
    { message_id: 'm', file_name: 'clip.mp4' },
    expect.objectContaining({ content_type: 'text/markdown' }),
    expect.objectContaining({ content_type: 'video/mp4' }),
    expect.objectContaining({ content_type: 'application/octet-stream' }),
  ])
})
