import { describe, expect, it } from 'vitest'
import { cleanProductEvent, officialAppOpened, productEventsDestination, productEventRequest } from '../../apps/desktop/shared/product-events'

const KEY = `phc_${'k'.repeat(40)}`

describe('product event contract', () => {
  it('accepts only official App openings at the source and only listed ids on the wire', () => {
    for (const origin of ['attachment', 'fork', 'folder', undefined]) expect(officialAppOpened('office', origin)).toBeNull()
    for (const origin of ['market', 'preinstalled']) {
      expect(officialAppOpened('private', origin)).toBeNull()
      expect(officialAppOpened('office', origin)).toEqual({ event: 'official_app_opened', app: 'office' })
    }
    expect(cleanProductEvent({ event: 'official_app_opened', app: 'private' })).toBeNull()
    expect(cleanProductEvent({ event: 'official_app_opened', app: 'office', name: 'private' })?.properties).toEqual({ app: 'office' })
  })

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

  it.each([null, 'app_opened', {}, { event: 'page_viewed' }, { event: 'toString' }, { event: 'agent_create' }, { event: 'agent_create', result: 'cancelled' }, { event: 'agent_start_failed', reason: 'connect ECONNREFUSED 10.0.0.1:443' }])('refuses what is not a listed event: %j', input => {
    expect(cleanProductEvent(input)).toBeNull()
  })

  it('sends only where both build values are well formed', () => {
    expect(productEventsDestination('https://events.example.test', KEY)).toEqual({ url: 'https://events.example.test/i/v1/analytics/events', key: KEY })
    for (const [host, key] of [['', KEY], ['https://events.example.test', ''], ['http://events.example.test', KEY], ['https://u:p@events.example.test', KEY], ['https://events.example.test/path', KEY], ['https://events.example.test', 'phx_personal']]) {
      expect(productEventsDestination(host!, key!)).toBeNull()
    }
  })

  it('identifies an account by its hash only and asks for no profile or location', () => {
    const stamp = { id: 'i', account: 'a'.repeat(64), time: 't', version: '1.0.0', system: 'darwin', channel: 'beta' }
    expect(JSON.parse(productEventRequest({ event: 'app_opened', properties: {} }, stamp))).toEqual({
      created_at: 't',
      batch: [{ event: 'app_opened', uuid: 'i', distinct_id: stamp.account, timestamp: 't', options: { process_person_profile: false },
        properties: { app_version: '1.0.0', os: 'darwin', channel: 'beta', source: 'desktop', $geoip_disable: true } }],
    })
  })
})

it('rejects free-form limit, purchase, later failure and login properties', () => {
  expect(cleanProductEvent({ event: 'limit_shown', reason: 'secret' })).toBeNull()
  expect(cleanProductEvent({ event: 'purchase_opened', entry: 'secret' })).toBeNull()
  expect(cleanProductEvent({ event: 'agent_later_failed', engine: 'codex', reason: 'secret' })).toBeNull()
  expect(cleanProductEvent({ event: 'engine_login', engine: 'secret', result: 'ok' })).toBeNull()
  expect(cleanProductEvent({ event: 'engine_login', engine: 'codex', result: 'failed', reason: 'secret', email: 'secret' }))
    .toEqual({ event: 'engine_login', properties: { engine: 'codex', result: 'failed' } })
})

it('only accepts explicit fixed answers, never a custom role or a blank survey', () => {
  const event = 'onboarding_answers'
  expect(cleanProductEvent({ event })).toBeNull()
  expect(cleanProductEvent({ event, role: 'private', purpose: 'student', discovery: 'unknown' })).toBeNull()
  expect(cleanProductEvent({ event, discovery: 'friend', role: 'other', text: 'secret', purpose: 'writing' }))
    .toEqual({ event, properties: { discovery: 'friend', role: 'other', purpose: 'writing' } })
})

it('drops the retired first-screen event even from an older renderer', () => {
  expect(cleanProductEvent({ event: 'onboarding_step', step: 'home' })).toBeNull()
})
