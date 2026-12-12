// @vitest-environment jsdom
// A desktop chat file's ordered commit: one request answers the message and its upload plan (asked with parts: main
// uploads with signed part PUTs), and main is handed that plan for the message's held bytes.
import { beforeAll, expect, it, vi } from 'vitest'

const invoke = vi.fn(async (..._args: unknown[]) => undefined)
const SHA = 'ab'.repeat(32)
const MESSAGE = '11111111-1111-4111-8111-111111111111'
const PLAN = { status: 'upload', staging_key: `direct/me/${MESSAGE}`, url: 'https://store.invalid/', fields: {}, max_bytes: 64 }
let commitCloudChatAttachment: typeof import('../../../../apps/desktop/src/lib/attachmentsEndpoint').commitCloudChatAttachment
beforeAll(async () => {
  Object.assign(window, { electronAPI: { invoke, eventOn: vi.fn() } })
  ;({ commitCloudChatAttachment } = await import('../../../../apps/desktop/src/lib/attachmentsEndpoint'))
})

it('commits with sha256 and size and no upload key, then begins the held upload with the answered plan', async () => {
  const bodies: Record<string, unknown>[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)))
    return Response.json({ message: { id: MESSAGE, seq: 7 }, staging_key: PLAN.staging_key, plan: PLAN })
  })
  const message = await commitCloudChatAttachment({ supabaseUrl: 'https://db.invalid', anonKey: 'anon', token: 'token', fetch },
    { message_id: MESSAGE, chat_id: 'chat', sender_user_id: 'me', file_name: 'a.bin', sha256: SHA, size_bytes: 64 })
  expect(message).toEqual({ id: MESSAGE, seq: 7 })
  expect(bodies).toEqual([{ message_id: MESSAGE, chat_id: 'chat', sender_user_id: 'me', file_name: 'a.bin', sha256: SHA, size_bytes: 64, request_id: MESSAGE, parts: true }])
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('attachments:begin', { messageId: MESSAGE, stagingKey: PLAN.staging_key, plan: PLAN }))
})
