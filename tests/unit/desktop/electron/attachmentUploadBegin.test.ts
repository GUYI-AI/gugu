// A chat send's file in the account's upload host: prepare hashes it and holds its bytes by message id, asking the
// service nothing; begin hands the queue the plan the commit answered. Bytes this run no longer holds resume from the
// server's list of pending uploads, as after a restart.
import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { testAttachmentUploads } from '../../../support/attachmentUploadHost'

const BODY = new TextEncoder().encode('notes for the chat')
const SHA = createHash('sha256').update(BODY).digest('hex')
const MESSAGE = '11111111-1111-4111-8111-111111111111'
function service(finish: () => Response = () => Response.json({ status: 'ready' })) {
  const routes: Array<{ route: string; body: Record<string, unknown> }> = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    const route = String(url).split('/attachments/')[1]!
    routes.push({ route, body: JSON.parse(String(init?.body)) })
    return route === 'pending' ? Response.json({ uploads: [] }) : finish()
  })
  return { routes, endpoint: async () => ({ supabaseUrl: 'https://db.invalid', anonKey: 'anon', token: 'token', fetch }) }
}
const request = { file: { name: 'notes.txt', path: '', size: BODY.byteLength, contentType: 'text/plain', data: BODY.slice().buffer }, chatId: 'chat', as: 'owner', messageId: MESSAGE }

it('prepare only hashes; begin uploads the held bytes under the key and plan the commit answered', async () => {
  const s = service()
  const host = testAttachmentUploads(s.endpoint)
  expect(await host.prepare(request)).toEqual({ sha256: SHA, size_bytes: BODY.byteLength })
  expect(s.routes).toEqual([])
  const key = `direct/owner/${MESSAGE}`
  await host.begin({ messageId: MESSAGE, stagingKey: key, plan: { status: 'stored', staging_key: key, url: '', fields: {}, max_bytes: BODY.byteLength } })
  await vi.waitFor(() => expect(s.routes.map(r => r.route)).toEqual(['finish']))
  expect(s.routes[0]!.body).toMatchObject({ staging_key: key, message_id: MESSAGE, file_name: 'notes.txt' })
})

it('a message this run holds no bytes for resumes from the pending list', async () => {
  const s = service()
  const host = testAttachmentUploads(s.endpoint)
  await host.begin({ messageId: MESSAGE, stagingKey: `direct/owner/${MESSAGE}`, plan: null })
  expect(s.routes.map(r => r.route)).toEqual(['pending'])
})

it('a message read back (no key) lets go of its held bytes and resumes from the pending list', async () => {
  const s = service()
  const host = testAttachmentUploads(s.endpoint)
  await host.prepare(request)
  await host.begin({ messageId: MESSAGE, stagingKey: null, plan: null })
  expect(s.routes.map(r => r.route)).toEqual(['pending'])
})

it('a dropped send lets go of its held bytes', async () => {
  const s = service()
  const host = testAttachmentUploads(s.endpoint)
  await host.prepare(request)
  await host.drop(MESSAGE)
  await host.begin({ messageId: MESSAGE, stagingKey: `direct/owner/${MESSAGE}`, plan: null })
  expect(s.routes.map(r => r.route)).not.toContain('finish')
})

it('a committed message whose upload the server no longer holds fails for good: no waiting, no asking again', async () => {
  vi.useFakeTimers()
  try {
    // A commit replayed after its upload's hold: the message is there, its receipt is gone.
    const s = service(() => Response.json({ error: 'upload_not_found', message: 'no declared upload' }, { status: 404 }))
    const progress = vi.fn()
    const host = testAttachmentUploads(s.endpoint, progress)
    await host.prepare(request)
    const key = `direct/owner/${MESSAGE}`
    await host.begin({ messageId: MESSAGE, stagingKey: key, plan: { status: 'stored', staging_key: key, url: '', fields: {}, max_bytes: BODY.byteLength } })
    await vi.waitFor(() => expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({ messageId: MESSAGE, failed: true, final: true })))
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(s.routes.map(r => r.route)).toEqual(['finish'])
  } finally { vi.useRealTimers() }
})
