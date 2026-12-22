import { describe, expect, it, vi } from 'vitest'
import { cleanProductEvent, productEventsDestination, productEventsRequest, type PendingProductEvent } from '../../apps/desktop/shared/product-events'
import { createProductEventQueue } from '../../apps/desktop/shared/product-events-queue'

const A = 'a'.repeat(64)
const B = 'b'.repeat(64)
const KEY = `phc_${'k'.repeat(40)}`

describe('product event contract', () => {
  it('keeps only listed fields with listed values', () => {
    expect(cleanProductEvent({
      event: 'agent_create', result: 'failed', reason: 'harness-missing', engine: 'codex', duration_ms: 12.6,
      message: 'private words', path: '/Users/someone/file.txt', email: 'person@example.test',
    })).toEqual({ event: 'agent_create', properties: { result: 'failed', reason: 'harness-missing', engine: 'codex', duration_ms: 13 } })
  })

  it.each(['/Users/someone/file', 'person@example.test', 'two words', '中文', 'x'.repeat(41), ''])('drops an optional name that is not a short code name: %s', reason => {
    expect(cleanProductEvent({ event: 'engine_install', engine: 'codex', result: 'failed', reason })).toEqual({ event: 'engine_install', properties: { engine: 'codex', result: 'failed' } })
    expect(cleanProductEvent({ event: 'engine_install', engine: reason, result: 'failed' })).toBeNull()
  })

  it.each([null, 'app_opened', {}, { event: 'page_viewed' }, { event: 'toString' }, { event: 'agent_create' }, { event: 'agent_create', result: 'cancelled' }])('refuses what is not a listed event: %j', input => {
    expect(cleanProductEvent(input)).toBeNull()
  })

  it('sends only where both build values are well formed', () => {
    expect(productEventsDestination('https://events.example.test', KEY)).toEqual({ url: 'https://events.example.test/i/v1/analytics/events', key: KEY })
    for (const [host, key] of [['', KEY], ['https://events.example.test', ''], ['http://events.example.test', KEY], ['https://u:p@events.example.test', KEY], ['https://events.example.test/path', KEY], ['https://events.example.test', 'phx_personal']]) {
      expect(productEventsDestination(host!, key!)).toBeNull()
    }
  })

  it('identifies an account by its hash only and asks for no profile or location', () => {
    const row: PendingProductEvent = { event: 'app_opened', properties: {}, id: 'i', scope: A, time: 't', version: '1.0.0', system: 'darwin', channel: 'beta' }
    expect(JSON.parse(productEventsRequest([row], 'now'))).toEqual({
      created_at: 'now',
      batch: [{ event: 'app_opened', uuid: 'i', distinct_id: A, timestamp: 't', options: { process_person_profile: false },
        properties: { app_version: '1.0.0', os: 'darwin', channel: 'beta', source: 'desktop', $geoip_disable: true } }],
    })
  })
})

let serial = 0
function queueOf(scope: { now?: string }, disk: { rows: unknown }) {
  const send = vi.fn(async (_batch: readonly PendingProductEvent[], _signal: AbortSignal) => undefined as void)
  const queue = createProductEventQueue({
    scope: () => scope.now, now: Date.now, read: async () => disk.rows, save: async rows => { disk.rows = JSON.parse(JSON.stringify(rows)) }, send,
    stamp: () => ({ id: `00000000-0000-4000-8000-${String(++serial).padStart(12, '0')}`, time: new Date().toISOString(), version: '1.0.0', system: 'darwin', channel: 'beta' }),
  })
  return { queue, send }
}

describe('product event queue', () => {
  it('keeps a failed batch and sends it with the next flush, once', async () => {
    const disk = { rows: [] as unknown }
    const { queue, send } = queueOf({ now: A }, disk)
    queue.add({ event: 'app_opened' })
    send.mockRejectedValueOnce(new Error('offline'))
    await expect(queue.flush()).rejects.toThrow('offline')
    expect(queue.size()).toBe(1)
    await queue.flush()
    await queue.saved()
    expect(send.mock.calls[1]![0]).toHaveLength(1)
    expect(disk.rows).toEqual([])
    await queue.flush()
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('keeps what was added while a batch was on its way', async () => {
    const { queue, send } = queueOf({ now: A }, { rows: [] })
    queue.add({ event: 'app_opened' })
    send.mockImplementationOnce(async () => { queue.add({ event: 'engine_checked', engine: 'codex', result: 'usable' }) })
    await queue.flush()
    expect(queue.size()).toBe(1)
  })

  it('takes nothing without a consenting account and drops what waits for another one', async () => {
    const scope: { now?: string } = { now: A }
    const disk = { rows: [] as unknown }
    const { queue, send } = queueOf(scope, disk)
    queue.add({ event: 'app_opened' })
    scope.now = undefined
    expect(queue.add({ event: 'app_opened' })).toBe(false)
    scope.now = B
    await queue.flush()
    await queue.saved()
    expect(send).not.toHaveBeenCalled()
    expect(disk.rows).toEqual([])
  })

  it('reads the last run back for the same account, cleaned again, and not when too old', async () => {
    const disk = { rows: [] as unknown }
    const last = queueOf({ now: A }, disk).queue
    last.add({ event: 'app_opened' })
    await last.saved()
    const [row] = disk.rows as PendingProductEvent[]
    disk.rows = [row, { ...row, properties: { text: 'private' } }, { ...row, scope: B }, { ...row, time: new Date(Date.now() - 8 * 86_400_000).toISOString() }, { ...row, id: '../x' }, 'junk']
    const { queue } = queueOf({ now: A }, disk)
    queue.start()
    queue.add({ event: 'app_opened' })
    await queue.saved()
    expect(queue.size()).toBe(3)
    expect(JSON.stringify(disk.rows)).not.toContain('private')
  })

  it('makes no caller wait for a disk or a receiver that never answers', () => {
    const never = () => new Promise<never>(() => undefined)
    const queue = createProductEventQueue({ scope: () => A, now: Date.now, read: never, save: never, send: never,
      stamp: () => ({ id: '00000000-0000-4000-8000-000000000001', time: new Date().toISOString(), version: '1.0.0', system: 'darwin', channel: 'beta' }) })
    queue.start()
    expect(queue.add({ event: 'app_opened' })).toBe(true)
    void queue.flush()
    expect(queue.add({ event: 'app_opened' })).toBe(true)
    queue.clear()
    expect(queue.size()).toBe(0)
  })

  it('brings nothing back that was cleared while the last run was still being read', async () => {
    const disk = { rows: [] as unknown }
    const last = queueOf({ now: A }, disk).queue
    last.add({ event: 'app_opened' })
    await last.saved()
    const { queue } = queueOf({ now: A }, disk)
    queue.start()
    queue.clear()
    await queue.saved()
    expect(queue.size()).toBe(0)
    expect(disk.rows).toEqual([])
  })

  it('never holds more than its limit', () => {
    const { queue } = queueOf({ now: A }, { rows: [] })
    for (let i = 0; i < 230; i += 1) queue.add({ event: 'app_opened' })
    expect(queue.size()).toBe(200)
  })
})
