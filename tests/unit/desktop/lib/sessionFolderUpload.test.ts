import { afterEach, expect, it, vi } from 'vitest'
import { placeFolderFile } from '@/lib/files/attachmentsEndpoint'
import { runtimeEgress } from '@gugu/core/shared/egress'

vi.mock('@/lib/attachmentServer', () => ({ attachmentsEndpoint: async () => ({ supabaseUrl: 'https://api.invalid', fetch: runtimeEgress().fetch }) }))
vi.mock('@/lib/attachmentUploads', () => ({ beginAttachmentUpload: vi.fn() }))
vi.mock('@/lib/imagePreview', () => ({ imagePreview: vi.fn(), mediaPreview: vi.fn(), imageSize: vi.fn() }))
vi.mock('@/i18n', () => ({ i18n: { t: (key: string) => key } }))
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

it('one full upload per outbox attempt, fresh request and permit for the next send', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const issued: string[] = [], posted: string[] = [], placed: string[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    if (url.endsWith('/upload')) {
      expect(body.parts).toBeUndefined()
      issued.push(body.request_id)
      return Response.json({ status: 'upload', staging_key: 'direct/test/' + body.request_id,
        url: 'https://storage.invalid/' + body.request_id, fields: {}, max_bytes: 10,
        expires_at: new Date(Date.now() + 300_000).toISOString() })
    }
    expect(url).toMatch(/\/place$/)
    placed.push(body.staging_key)
    return Response.json({ item: { id: 'placed' } })
  })
  vi.stubGlobal('XMLHttpRequest', class {
    upload = {}
    status = 0
    onload?: () => void
    open(_method: string, url: string) { posted.push(url) }
    setRequestHeader() {}
    send() { this.status = issued.length === 1 ? 503 : 204; this.onload?.() }
  })
  const place = () => placeFolderFile(new File(['abc'], 'tiny.bin'), { chatId: 'folder', owner: 'owner' })
  const first = expect(place()).rejects.toThrow(/503/)
  for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(1_000)
  await first
  await expect(place()).resolves.toMatchObject({ itemId: 'placed' })
  expect(new Set(issued).size).toBe(2)
  expect(posted).toEqual(issued.map(id => 'https://storage.invalid/' + id))
  expect(placed).toEqual(['direct/test/' + issued[1]])
})

it('aborts the old request before an immediate new permit; progress can run past five minutes', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const requests: string[] = [], events: string[] = []
  const started = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    if (url.endsWith('/upload')) {
      requests.push(body.request_id)
      return Response.json({ status: 'upload', staging_key: 'direct/test/' + requests.length,
        url: 'https://storage.invalid/' + requests.length, fields: {}, max_bytes: 10,
        expires_at: new Date(Date.now() + 1_604_000).toISOString() })
    }
    expect(url).toMatch(/\/place$/)
    events.push(body.staging_key)
    return Response.json({ item: { id: 'placed' } })
  })
  vi.stubGlobal('XMLHttpRequest', class {
    upload: { onprogress?: (event: object) => void } = {}
    status = 204
    onload?: () => void
    open() { events.push('start'); started[requests.length - 1].resolve() }
    abort() { events.push('abort') }
    setRequestHeader() {}
    send() {
      if (requests.length === 1) return
      for (let i = 1; i <= 8; i++) setTimeout(() => this.upload.onprogress?.({ lengthComputable: true, loaded: i, total: 9 }), 40_000 * i)
      setTimeout(() => this.onload?.(), 330_000)
    }
  })
  const file = new File(['123456789'], 'small.bin')
  const send = (signal?: AbortSignal) => placeFolderFile(file, { chatId: 'folder', owner: 'owner' }, { signal })
  const cancel = new AbortController()
  const aborted = expect(send(cancel.signal)).rejects.toThrow()
  await started[0].promise
  cancel.abort()
  await aborted
  const second = expect(send()).resolves.toMatchObject({ itemId: 'placed' })
  await started[1].promise
  await vi.advanceTimersByTimeAsync(340_000)
  await second
  expect(new Set(requests).size).toBe(2)
  expect(events).toEqual(['start', 'abort', 'start', 'direct/test/2'])
})
