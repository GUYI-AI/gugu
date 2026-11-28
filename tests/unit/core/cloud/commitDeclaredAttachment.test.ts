// A file's message and its upload plan in one commit (attachments commit with sha256 + size_bytes + request_id and no
// staging_key): the request it sends, the permit roll-over on expired, the bounded wait on upload_in_progress.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { commitDeclaredAttachment, contentRequestId, type DeclaredCommitArgs } from '../../../../packages/core/src/cloud/attachmentsApi'

const SHA = 'ab'.repeat(32)
const MESSAGE = '11111111-1111-4111-8111-111111111111'
const args: DeclaredCommitArgs = { message_id: MESSAGE, chat_id: 'chat', sender_user_id: 'me', file_name: 'a.png', content_type: 'image/png', sha256: SHA, size_bytes: 64 }
const PLAN = { status: 'upload', staging_key: `direct/me/${MESSAGE}`, url: 'https://store.invalid/', fields: {}, max_bytes: 64 }
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })
function service(...answers: Array<[number, unknown]>) {
  const bodies: Record<string, unknown>[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    expect(String(url)).toBe('https://db.invalid/functions/v1/attachments/commit')
    bodies.push(JSON.parse(String(init?.body)))
    const [status, body] = answers.shift()!
    return Response.json(body, { status })
  })
  return { endpoint: { supabaseUrl: 'https://db.invalid', anonKey: 'anon', token: 'token', fetch }, bodies }
}

it('sends the declared commit with no upload key under the message id, and answers the message with its plan', async () => {
  const s = service([200, { message: { id: MESSAGE }, staging_key: PLAN.staging_key, plan: PLAN }])
  expect(await commitDeclaredAttachment(s.endpoint, args, { parts: true })).toEqual({ message: { id: MESSAGE }, staging_key: PLAN.staging_key, plan: PLAN })
  expect(s.bodies).toEqual([{ ...args, request_id: MESSAGE, parts: true }])
  expect(s.bodies[0]).not.toHaveProperty('staging_key')
})

it('a repeated commit whose permit closed answers no plan', async () => {
  const s = service([200, { message: { id: MESSAGE }, staging_key: PLAN.staging_key, plan: null }])
  expect(await commitDeclaredAttachment(s.endpoint, args, { parts: false })).toEqual({ message: { id: MESSAGE }, staging_key: PLAN.staging_key, plan: null })
  expect(s.bodies[0]).not.toHaveProperty('parts')
})

it('an expired permit moves to the request id that follows it, as every upload does', async () => {
  const s = service([410, { error: 'expired', message: 'Upload permit expired' }], [200, { message: { id: MESSAGE }, staging_key: 'direct/me/next', plan: PLAN }])
  await commitDeclaredAttachment(s.endpoint, args, { parts: false })
  expect(s.bodies.map(body => body.request_id)).toEqual([MESSAGE, await contentRequestId('attachment-upload-permit', MESSAGE)])
})

it('waits while another permit writes the same bytes, then commits; other refusals are said', async () => {
  const s = service([409, { error: 'upload_in_progress', message: 'busy' }], [200, { message: { id: MESSAGE }, staging_key: PLAN.staging_key, plan: PLAN }])
  const sent = commitDeclaredAttachment(s.endpoint, args, { parts: false })
  await vi.advanceTimersByTimeAsync(1_000)
  await expect(sent).resolves.toMatchObject({ message: { id: MESSAGE } })
  expect(s.bodies.map(body => body.request_id)).toEqual([MESSAGE, MESSAGE])
  const refused = service([429, { error: 'account_storage_full', message: 'full' }])
  await expect(commitDeclaredAttachment(refused.endpoint, args, { parts: false })).rejects.toMatchObject({ route: 'commit', status: 429, code: 'account_storage_full' })
})

it('against a server that requires the upload key in the commit, plans first and commits under the plan', async () => {
  const routes: string[] = [], bodies: Record<string, unknown>[] = []
  const answers: Array<[number, unknown]> = [
    [400, { error: 'invalid', message: 'staging_key is required' }],
    [200, PLAN],
    [200, { message: { id: MESSAGE } }],
  ]
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    routes.push(String(url).split('/attachments/')[1]!)
    bodies.push(JSON.parse(String(init?.body)))
    const [status, body] = answers.shift()!
    return Response.json(body, { status })
  })
  const endpoint = { supabaseUrl: 'https://db.invalid', anonKey: 'anon', token: 'token', fetch }
  expect(await commitDeclaredAttachment(endpoint, args, { parts: true })).toEqual({ message: { id: MESSAGE }, staging_key: PLAN.staging_key, plan: PLAN })
  expect(routes).toEqual(['commit', 'upload', 'commit'])
  expect(bodies[1]).toMatchObject({ request_id: MESSAGE, sha256: SHA, size_bytes: 64, parts: true })
  expect(bodies[2]).toMatchObject({ staging_key: PLAN.staging_key, sha256: SHA, message_id: MESSAGE })
})
