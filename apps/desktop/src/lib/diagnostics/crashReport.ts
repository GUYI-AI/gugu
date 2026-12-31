import { Capacitor } from '@capacitor/core'
import { Device } from '@capacitor/device'
import { redactReport } from '@gugu/session-shared/logger'
import { platform } from '../../platform'
import { appVersion } from '../appVersion'
import { collectFeedbackDiagnostics, FEEDBACK_CONTENT_MAX } from './feedback'
import { screenTrail } from './screenTrail'
import { within } from './within'

declare const __GUGU_TIER__: string | undefined
declare const __GUGU_SERVER_CHANNEL__: string | undefined

export type CrashBoundary = 'app' | 'shell' | 'session'
/** What the boundary held at the moment it caught. */
export type Crash = { error: unknown; componentStack: string; time: string; boundary: CrashBoundary; attempt: number }

// Stacks and messages travel as arrays of lines: the support desk's summary cuts every single string at 600 characters.
const MAX_LINES = 400
const MAX_LINE = 2000
const MAX_CAUSES = 5
/** A thrown value is read this deep and this many values wide. */
const MAX_DEPTH = 6
const MAX_VALUES = 2000
/** A part of the report that has not answered by now is left out, with that said. */
const READ_WITHIN_MS = 3000
const SECRET_FIELD = /(?:token|secret|password|passwd|passphrase|authorization|cookie|credential|signature|api[_-]?key|private[_-]?key)/i

function redact(value: unknown): unknown {
  if (typeof value === 'string') return redactReport(value)
  if (Array.isArray(value)) return value.map(redact)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([key, entry]) =>
    [key, typeof entry === 'string' && SECRET_FIELD.test(key) ? '[REDACTED]' : redact(entry)]))
}

const reason = (error: unknown) => error instanceof Error ? error.message : String(error)

/** A property of a thrown value. A getter that throws is reported, never allowed to stop the report. */
function property(target: unknown, key: string): unknown {
  try {
    return (target as Record<string, unknown>)[key]
  } catch (error) {
    return `[unreadable: ${reason(error)}]`
  }
}

/** A thrown value as plain data: cycles, throwing getters and unserializable values are all said in place. */
function plain(value: unknown, seen = new Set<object>(), budget = { left: MAX_VALUES }): unknown {
  if (typeof value === 'bigint' || typeof value === 'symbol' || typeof value === 'function') return String(value)
  if (value === null || typeof value !== 'object') return value
  if (seen.has(value)) return '[circular]'
  if (seen.size >= MAX_DEPTH) return '[nested]'
  try {
    seen.add(value)
    const keys = Object.keys(value)
    if (value instanceof Error) for (const key of ['name', 'message', 'stack', 'cause']) if (!keys.includes(key) && key in value) keys.push(key)
    const entries = keys.filter(() => budget.left-- > 0).map((key) => [key, plain(property(value, key), seen, budget)] as const)
    return Array.isArray(value) ? entries.map(([, entry]) => entry) : Object.fromEntries(entries)
  } catch (error) {
    return `[unreadable: ${reason(error)}]`
  } finally {
    seen.delete(value)
  }
}

function lines(text: string | null | undefined): string[] {
  // Redacted before splitting: a private key block spans lines.
  return redactReport(text ?? '').split('\n').filter((line) => line.trim()).slice(0, MAX_LINES).map((line) => line.trimEnd().slice(0, MAX_LINE))
}

/** A value as lines of JSON, its secret-named fields removed. */
const jsonLines = (value: unknown) => lines(JSON.stringify(redact(value), null, 1))

const textLines = (value: unknown) => typeof value === 'object' && value !== null ? jsonLines(plain(value)) : lines(value === undefined ? '' : String(value))

function ownFields(error: Error): string[] {
  try {
    const fields = Object.keys(error).filter((key) => !['name', 'message', 'stack', 'cause'].includes(key))
    return fields.length ? jsonLines(Object.fromEntries(fields.map((key) => [key, plain(property(error, key))]))) : []
  } catch (error) {
    return [`unreadable fields: ${reason(error)}`]
  }
}

function describeError(thrown: unknown) {
  if (!(thrown instanceof Error)) {
    const text = typeof thrown === 'object' && thrown !== null ? jsonLines(plain(thrown)) : lines(String(thrown))
    return { name: `thrown ${typeof thrown}`, message: text, stack: [], fields: [] }
  }
  return {
    name: String(property(thrown, 'name')),
    message: textLines(property(thrown, 'message')),
    stack: textLines(property(thrown, 'stack')),
    fields: ownFields(thrown),
  }
}

function causesOf(thrown: unknown) {
  const causes: ReturnType<typeof describeError>[] = []
  let current = thrown instanceof Error ? property(thrown, 'cause') : undefined
  while (current !== undefined && current !== null && causes.length < MAX_CAUSES) {
    causes.push(describeError(current))
    current = current instanceof Error ? property(current, 'cause') : undefined
  }
  return causes
}

/** A part the device would not give is reported as why, never left out silently and never stops the report. */
async function reading<T>(read: () => Promise<T>): Promise<T | { unavailable: string }> {
  try {
    return await within(READ_WITHIN_MS, read())
  } catch (error) {
    return { unavailable: reason(error) }
  }
}

type HighEntropy = { getHighEntropyValues(hints: string[]): Promise<Record<string, unknown>> }

async function deviceReading() {
  const hints = (navigator as Navigator & { userAgentData?: HighEntropy }).userAgentData
  const { memory } = performance as Performance & { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }
  const { connection, deviceMemory } = navigator as Navigator & { connection?: { effectiveType?: string }; deviceMemory?: number }
  return {
    // Model, operating system and web view as the phone shell reports them.
    native: Capacitor.isNativePlatform() ? await reading(() => Device.getInfo()) : undefined,
    // The same facts from the browser engine, where it offers them (desktop and Android Chromium).
    engine: hints ? await reading(() => hints.getHighEntropyValues(['model', 'platformVersion', 'architecture', 'fullVersionList'])) : undefined,
    cpu_cores: navigator.hardwareConcurrency,
    memory_gb: deviceMemory,
    js_heap_used: memory?.usedJSHeapSize,
    js_heap_limit: memory?.jsHeapSizeLimit,
    connection: connection?.effectiveType,
    languages: [...(navigator.languages ?? [])],
    color_scheme: document.documentElement.dataset.theme,
    html_attributes: Object.fromEntries([...document.documentElement.attributes].map((attribute) => [attribute.name, attribute.value.slice(0, 200)])),
  }
}

/** The script files this page had loaded, by name: their content hashes pin the exact build a stack position is in. */
function loadedScripts(): string[] {
  return performance.getEntriesByType('resource').map((entry) => entry.name).filter((name) => /\.m?js(?:$|\?)/.test(name)).map((name) => name.slice(name.lastIndexOf('/') + 1)).slice(-MAX_LINES)
}

/** The message the report is filed under. It reaches the support conversation as written, so it locates the crash alone. */
function headline(crash: Crash, error: ReturnType<typeof describeError>, componentStack: string[], facts: string[]): string {
  const head = ['Interface crash report', `${error.name}: ${error.message.join('\n').slice(0, 500)}`, ...facts].join('\n')
  // A frame's position repeats a long bundle address; here only its file name is kept.
  const short = (frames: string[], count: number) => frames.slice(0, count).map((frame) => frame.trim().replace(/(?:[a-z-]+:\/\/)[^\s()]*\//gi, ''))
  const stack = short(error.stack.filter((line) => /^\s*at |@/.test(line)), 8)
  const components = short(componentStack, 24)
  return [head, '', 'Components:', ...components, '', 'Stack:', ...stack].join('\n').slice(0, FEEDBACK_CONTENT_MAX)
}

export async function buildCrashReport(crash: Crash) {
  const error = describeError(crash.error)
  const componentStack = lines(crash.componentStack)
  const version = await reading(() => appVersion.fetch())
  const device = await deviceReading()
  const snapshot = collectFeedbackDiagnostics({})
  const screens = screenTrail()
  const native = device.native && !('unavailable' in device.native) ? device.native : null
  const report = {
    boundary: crash.boundary,
    time: crash.time,
    attempt: crash.attempt,
    error,
    causes: causesOf(crash.error),
    component_stack: componentStack,
    app: {
      version,
      build_tag: typeof __GUGU_BUILD_TAG__ === 'string' ? __GUGU_BUILD_TAG__ : '',
      build_sha: typeof __GUGU_BUILD_SHA__ === 'string' ? __GUGU_BUILD_SHA__ : '',
      tier: typeof __GUGU_TIER__ === 'string' ? __GUGU_TIER__ : '',
      target: typeof __GUGU_TARGET__ === 'string' ? __GUGU_TARGET__ : '',
      server_channel: typeof __GUGU_SERVER_CHANNEL__ === 'string' ? __GUGU_SERVER_CHANNEL__ : '',
      platform: platform.kind,
    },
    device,
    page: { url: location.href, visibility: document.visibilityState, screens },
    scripts: loadedScripts(),
  }
  const versionText = typeof version === 'string' ? version : 'unknown'
  const content = headline(crash, error, componentStack, [
    `Version: ${versionText} ${report.app.build_tag}`.trimEnd(),
    `Platform: ${platform.kind}${Capacitor.isNativePlatform() ? `/${Capacitor.getPlatform()}` : ''}`,
    `Device: ${native ? `${native.model}, ${native.operatingSystem} ${native.osVersion}` : navigator.userAgent}`,
    `Screen: ${screens.at(-1)?.replace(/^\S+ /, '') ?? 'unknown'}`,
    `Boundary: ${crash.boundary}, time: ${crash.time}`,
  ])
  return {
    content: redactReport(content),
    appVersion: versionText,
    diagnostics: redact({ crash: report, ...snapshot }) as Record<string, unknown>,
  }
}
