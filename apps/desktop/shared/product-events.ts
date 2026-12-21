/**
 * Product events: the few hand-written steps that tell where a new user stops. This file is the whole outgoing contract.
 * Every event is rebuilt from the tables below just before it is kept and again before it is sent: a name, field or value
 * that is not listed never leaves the device. No message text, file name, path, email or name has a field here.
 */
const ENGINE_STATES = ['usable', 'outdated', 'broken', 'missing'] as const
const STEP_ACTIONS = ['entered', 'completed', 'back', 'skipped'] as const
const RESULTS = ['ok', 'failed', 'cancelled'] as const
const TURN_RESULTS = ['completed', 'failed', 'stopped'] as const

/** `flow`, `step`, `engine` and `reason` are short names written in the code, never text a person or a program produced. */
export type ProductEvent =
  | { event: 'app_opened' }
  | { event: 'onboarding_step'; flow: string; step: string; action: (typeof STEP_ACTIONS)[number]; duration_ms?: number }
  | { event: 'engine_checked'; engine: string; result: (typeof ENGINE_STATES)[number] }
  | { event: 'engine_install'; engine: string; result: (typeof RESULTS)[number]; reason?: string; duration_ms?: number }
  | { event: 'engine_sign_in'; engine: string; result: (typeof RESULTS)[number]; reason?: string; duration_ms?: number }
  | { event: 'agent_create'; engine?: string; result: Exclude<(typeof RESULTS)[number], 'cancelled'>; reason?: string; duration_ms?: number }
  | { event: 'agent_first_turn'; result: (typeof TURN_RESULTS)[number]; reason?: string; first_reply_ms?: number; duration_ms?: number }

export type ProductEventProperties = Record<string, string | number>
export interface CleanProductEvent { event: ProductEvent['event']; properties: ProductEventProperties }

type Field = { required?: true; read: (value: unknown) => string | number | null }
const WEEK_MS = 7 * 86_400_000
const slug = (value: unknown) => typeof value === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/.test(value) ? value : null
const oneOf = (values: readonly string[]) => (value: unknown) => typeof value === 'string' && values.includes(value) ? value : null
const milliseconds = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= WEEK_MS ? Math.round(value) : null

const name: Field = { required: true, read: slug }
const optionalName: Field = { read: slug }
const duration: Field = { read: milliseconds }
const result = (values: readonly string[]): Field => ({ required: true, read: oneOf(values) })

const EVENTS: Record<ProductEvent['event'], Record<string, Field>> = {
  app_opened: {},
  onboarding_step: { flow: name, step: name, action: result(STEP_ACTIONS), duration_ms: duration },
  engine_checked: { engine: name, result: result(ENGINE_STATES) },
  engine_install: { engine: name, result: result(RESULTS), reason: optionalName, duration_ms: duration },
  engine_sign_in: { engine: name, result: result(RESULTS), reason: optionalName, duration_ms: duration },
  agent_create: { engine: optionalName, result: result(['ok', 'failed']), reason: optionalName, duration_ms: duration },
  agent_first_turn: { result: result(TURN_RESULTS), reason: optionalName, first_reply_ms: duration, duration_ms: duration },
}

const own = (input: object, key: string): unknown => Object.getOwnPropertyDescriptor(input, key)?.value

/** Rebuild an event from its table; null when it is not one, or lacks a field it must have. */
export function cleanProductEvent(input: unknown): CleanProductEvent | null {
  if (!input || typeof input !== 'object') return null
  const event = own(input, 'event')
  if (typeof event !== 'string' || !Object.hasOwn(EVENTS, event)) return null
  const properties: ProductEventProperties = {}
  for (const [key, field] of Object.entries(EVENTS[event as ProductEvent['event']])) {
    const value = field.read(own(input, key))
    if (value !== null) properties[key] = value
    else if (field.required) return null
  }
  return { event: event as ProductEvent['event'], properties }
}

export interface ProductEventsDestination { url: string; key: string }

/** Both come from the build. Either one missing or malformed means nothing is collected, kept or sent. */
export function productEventsDestination(host: string, key: string): ProductEventsDestination | null {
  if (!/^phc_[A-Za-z0-9]{20,100}$/.test(key)) return null
  try {
    const parsed = new URL(host)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') return null
    return { url: new URL('/i/v1/analytics/events', parsed).toString(), key }
  } catch { return null }
}

/** One event as it waits on disk. `scope` is the SHA-256 of the account id: the only identity that is kept or sent. */
export interface PendingProductEvent extends CleanProductEvent {
  id: string
  scope: string
  time: string
  version: string
  system: string
  channel: string
}

/** PostHog capture v1 (https://posthog.com/docs/api/capture-v1). No person profile is created and no location is looked up. */
export function productEventsRequest(pending: readonly PendingProductEvent[], now: string): string {
  return JSON.stringify({
    created_at: now,
    batch: pending.map(row => ({
      event: row.event,
      uuid: row.id,
      distinct_id: row.scope,
      timestamp: row.time,
      options: { process_person_profile: false },
      properties: { ...row.properties, app_version: row.version, os: row.system, channel: row.channel, source: 'desktop', $geoip_disable: true },
    })),
  })
}
