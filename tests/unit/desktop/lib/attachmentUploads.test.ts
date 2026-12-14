// @vitest-environment jsdom
/**
 * The files of sent messages, where this document uploads them itself (the phone, the web): the product's queue, service
 * client, link and clock; only the service and this device's copies are not.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const service = { broken: true, owed: ['a'], asked: [] as Array<{ at: number; route: string }> }
let start = 0
const fetch = async (url: string, init?: { body?: unknown }) => {
  const route = url.split('/').at(-1)!, body = JSON.parse(String(init?.body)) as { message_id?: string }
  service.asked.push({ at: (Date.now() - start) / 1_000, route })
  if (route === 'pending') return Response.json({ uploads: service.owed.map(id => ({
    message_id: id, chat_id: 'g', as: 'me', staging_key: `direct/me/${id}`, sha256: id, size_bytes: 3, content_type: 'text/plain', file_name: `${id}.txt` })) })
  if (service.broken) return Response.json({ error: 'failed' }, { status: 503 })
  if (route === 'upload') return Response.json({ status: 'stored' })
  if (route !== 'finish') throw new Error(`unexpected route ${route}`)
  service.owed = service.owed.filter(id => id !== body.message_id)
  return Response.json({})
}
vi.mock('../../../../apps/desktop/src/lib/attachmentServer', () => ({
  attachmentsEndpoint: async () => ({ supabaseUrl: 'https://backend.test', anonKey: 'anon', token: 't', fetch }),
}))
vi.mock('../../../../apps/desktop/src/lib/attachmentLocalCopies', () => ({ localAttachmentCopy: async () => new Blob(['abc']) }))

const { resumeAttachmentUploads, dropAttachmentUpload } = await import('../../../../apps/desktop/src/lib/files/attachmentUploads')
const { requests } = await import('../../../../apps/desktop/src/lib/connection/clock')
const { link } = await import('../../../../apps/desktop/src/lib/connection/link')

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** When the service was asked what is still owed: once for each round, however many files wait. */
const rounds = () => service.asked.filter(({ route }) => route === 'pending').map(({ at }) => at)

beforeEach(async () => {
  vi.useFakeTimers()
  start = Date.now()
  Object.assign(service, { broken: true, owed: ['a'], asked: [] })
  link.os(true)
})
afterEach(() => { for (const id of ['a', 'b']) dropAttachmentUpload(id); requests.clear(); link.os(true); vi.useRealTimers() })

it('the service answers 5xx: every file that waits goes again on the one clock; once they are up nothing is left on it', async () => {
  service.owed = ['a', 'b']
  await resumeAttachmentUploads()
  await wait(30_000)
  // One try asks three times itself, 1.5 s in all: 1, 2, 5 and 10 s after each.
  expect(rounds()).toEqual([0, 2.5, 6, 12.5, 24])
  expect(requests.waiting('uploads')).toBe(true)
  service.broken = false
  await wait(30_000)
  expect(service.owed).toEqual([])
  expect(requests.waiting('uploads')).toBe(false)
  const asked = service.asked.length
  await wait(600_000)
  expect(service.asked).toHaveLength(asked)
})

it('the link is down: it waits, however long; back, it goes at once', async () => {
  service.owed = ['c']
  await resumeAttachmentUploads()
  await wait(500)
  link.os(false)
  await wait(600_000)
  expect(rounds()).toEqual([0])
  service.broken = false
  link.os(true)
  await wait(0)
  expect(service.owed).toEqual([])
  expect(rounds()).toEqual([0, 600.5])
})
