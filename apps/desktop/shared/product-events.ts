/**
 * Product events: the few hand-written steps that tell where a new user stops. This file is the whole outgoing contract.
 * Every event is rebuilt from the tables below before it is sent: a name, field or value that is not listed never leaves
 * the device. No message text, file name, path, email or name has a field here.
 *
 * ❌ NEVER READ THE USER'S OWN DATA to fill, enrich or decide an event: not their files or folders, messages or agent
 * conversations, clipboard, screen, browser, environment variables, credentials or command output. An event says only
 * that a step inside Gugu itself happened, how it ended and how long it took. A change that needs more than that does
 * not belong here.
 */
export const surveyOptions = {
  discovery: ['search', 'social', 'friend', 'event', 'other'],
  role: ['student', 'research', 'engineering', 'product', 'design', 'marketing', 'other'],
  purpose: ['writing', 'analysis', 'development', 'learning', 'other'],
} as const
export type SurveyAnswers = { [K in keyof typeof surveyOptions]?: (typeof surveyOptions)[K][number] }

// Published IDs in gugu-apps ae0561a3. Review new entries here and in the console before counting them.
const officialApps = [
  'arcade', 'code-reincarnation', 'computer-use', 'context', 'data-lens', 'dataflow', 'day-calendar', 'github-pr',
  'gugu-contribution', 'jianghu', 'khan', 'mainline', 'office', 'omnisearch', 'paper-club', 'prompts', 'spexcode',
  'studio', 'team-board', 'turtle-soup', 'wechat', 'weread',
] as const

export function officialAppOpened(id: string, origin: string | undefined): ProductEvent | null {
  if (origin !== 'preinstalled' && origin !== 'market') return null
  const app = officialApps.find(key => key === id)
  return app ? { event: 'official_app_opened', app } : null
}

const ENGINES = ['claude', 'claude-code', 'codex', 'opencode', 'antigravity', 'gemini', 'gemini-cli', 'other'] as const
const FAILURE_KINDS = ['platform_refused', 'sign_in_required', 'network', 'timeout', 'authentication', 'quota', 'rateLimited', 'modelUnavailable', 'generic'] as const
const ENTRIES = ['usage', 'settings', 'session', 'cloud', 'subscription'] as const
export type PurchaseEntry = (typeof ENTRIES)[number]
export const eventEngine = (value: string) => ENGINES.find(engine => engine === value) ?? 'other'
export const eventFailure = (value?: string) => FAILURE_KINDS.find(kind => kind === value) ?? 'generic'
const RESULTS = ['ok', 'failed', 'cancelled'] as const
const TURN_RESULTS = ['completed', 'failed', 'stopped'] as const

/** `step`, `engine` and `reason` are short names written in the code, never text a person or a program produced. */
export type ProductEvent =
  | ({ event: 'onboarding_answers' } & SurveyAnswers)
  | { event: 'app_opened' }
  | { event: 'official_app_opened'; app: (typeof officialApps)[number] }
  | { event: 'limit_shown'; reason: string }
  | { event: 'purchase_opened'; entry: PurchaseEntry }
  | { event: 'agent_later_failed'; engine: string; reason: string }
  | { event: 'engine_login'; engine: string; result: 'ok' | 'failed'; reason?: 'start' | 'sign_in' | 'confirm' }
  | { event: 'onboarding_step'; step: string }
  | { event: 'engine_install'; engine: string; result: (typeof RESULTS)[number]; reason?: string; duration_ms?: number }
  | { event: 'agent_create'; engine?: string; result: Exclude<(typeof RESULTS)[number], 'cancelled'>; reason?: string; duration_ms?: number }
  | { event: 'agent_start_failed'; reason: string }
  | { event: 'agent_first_turn'; result: (typeof TURN_RESULTS)[number]; reason?: string; first_reply_ms?: number; duration_ms?: number }

type ProductEventProperties = Record<string, string | number>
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
  onboarding_answers: {
    discovery: { read: oneOf(surveyOptions.discovery) },
    role: { read: oneOf(surveyOptions.role) },
    purpose: { read: oneOf(surveyOptions.purpose) },
  },
  app_opened: {},
  official_app_opened: { app: result(officialApps) },
  limit_shown: { reason: result(['membership-required', 'team-monthly-cap-reached', 'team-credits-exhausted', 'agent_total', 'groups_per_user', 'storage_bytes', 'download_bytes', 'friends', 'devices', 'cloud_computers', 'tunnels']) },
  purchase_opened: { entry: result(ENTRIES) },
  agent_later_failed: { engine: result(ENGINES), reason: result(FAILURE_KINDS) },
  engine_login: { engine: result(ENGINES), result: result(['ok', 'failed']), reason: { read: oneOf(['start', 'sign_in', 'confirm']) } },
  onboarding_step: { step: name },
  engine_install: { engine: name, result: result(RESULTS), reason: optionalName, duration_ms: duration },
  agent_create: { engine: optionalName, result: result(['ok', 'failed']), reason: optionalName, duration_ms: duration },
  agent_start_failed: { reason: name },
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
  if (event === 'onboarding_answers' && !Object.keys(properties).length) return null
  return { event: event as ProductEvent['event'], properties }
}

export interface ProductEventsDestination { url: string; key: string }

/** Both come from the build. Either one missing or malformed means nothing is collected or sent. */
export function productEventsDestination(host: string, key: string): ProductEventsDestination | null {
  if (!/^phc_[A-Za-z0-9]{20,100}$/.test(key)) return null
  try {
    const parsed = new URL(host)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') return null
    return { url: new URL('/i/v1/analytics/events', parsed).toString(), key }
  } catch { return null }
}

/** `account` is the SHA-256 of the account id: the only identity that is sent. */
export interface ProductEventStamp { id: string; account: string; time: string; version: string; system: string; channel: string; source?: 'mobile' }

/** PostHog capture v1 (https://posthog.com/docs/api/capture-v1). No person profile is created and no location is looked up. */
export function productEventRequest({ event, properties }: CleanProductEvent, stamp: ProductEventStamp): string {
  return JSON.stringify({
    created_at: stamp.time,
    batch: [{
      event,
      uuid: stamp.id,
      distinct_id: stamp.account,
      timestamp: stamp.time,
      options: { process_person_profile: false },
      properties: { ...properties, app_version: stamp.version, os: stamp.system, channel: stamp.channel, source: stamp.source ?? 'desktop', $geoip_disable: true },
    }],
  })
}

/** Only today's fixed categories, never an event payload. A missing or broken store must not cause a flood. */
export function firstFailureToday(event: CleanProductEvent, read: () => string | null, write: (value: string) => void): boolean {
  if (event.event !== 'agent_later_failed') return true
  const day = new Date().toISOString().slice(0, 10)
  const key = event.properties.engine + ':' + event.properties.reason
  try {
    const saved = read()
    const record = saved === null ? null : JSON.parse(saved)
    const seen = record?.day === day ? record.seen : []
    if (!Array.isArray(seen) || seen.includes(key)) return false
    write(JSON.stringify({ day, seen: [...seen, key] }))
    return true
  } catch { return false }
}

/** Once per account and run, with a new app-open on a new day. */
export function productEventFilter() {
  const told = new Set<string>()
  return (account: string, event: CleanProductEvent) => {
    const once = event.event === 'onboarding_step' ? event.properties.step : event.event === 'app_opened' ? new Date().toDateString() : null
    if (once === null) return true
    const key = account + ' ' + event.event + ' ' + once
    if (told.has(key)) return false
    told.add(key)
    return true
  }
}

export function productEventHeaders(key: string, time: string, requestId: string, source: 'desktop' | 'mobile') {
  return {
    authorization: 'Bearer ' + key, 'content-type': 'application/json',
    'posthog-sdk-info': 'gugu-' + source + '/1', 'posthog-request-id': requestId, 'posthog-attempt': '1', 'posthog-request-timestamp': time,
  }
}
