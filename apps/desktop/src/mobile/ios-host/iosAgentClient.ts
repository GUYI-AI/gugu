import { getLocaleSnapshot } from '@/i18n/runtime'
import { mobileWorkspaceText } from '@/i18n/registerMobileWorkspaceCatalog'
import type { SupportedLocale } from '../../../shared/locale'
import { Capacitor, registerPlugin } from '@capacitor/core'
import { redactSecrets } from '@gugu/session-shared/logger'
import type { IOSOwnerBinding } from '../ios-runtime/iosOwnerClient'

export type IOSHostStatus = 'starting' | 'ready' | 'failed' | 'stopped' | 'interrupted'
export interface IOSHostSession {
  agentUserId: string
  sessionId: string
  displayName: string
  status: string
  chatId: string
  modelId: string
  lastActiveAt?: string | null
}
export interface IOSHostState {
  ownerId: string
  deviceId: string
  status: IOSHostStatus
  ready: boolean
  taskTimeline: boolean
  sessions: readonly IOSHostSession[]
  project: { id: string; name: string; path: string } | null
  lastHeartbeatAt: number | null
  error: string | null
  errorCode: string | null
}
export type IOSHostChannel =
  | `appSettings.${'get' | 'getWithMeta' | 'update'}`
  | `sessionTimeline.${'sessionsList' | 'sessionOfAgent' | 'sessionCreateOptions' | 'sessionCreateModels'
    | 'sessionSnapshot' | 'sessionAfter' | 'sessionOlder' | 'sessionOptions'
    | 'sessionCreate' | 'sessionSend' | 'sessionRespond' | 'sessionQueue' | 'sessionCancel'
    | 'sessionSetOption' | 'sessionReloadModel'}`
  | 'sessions.markSessionSeen' | 'sessions.attentionEvents' | 'sessions.lifeView'
  /** This page's session-host window on the iOS host (`GuguIOSSessionHost`), as on any other machine. */
  | `taskhost.${'open' | 'frame' | 'close' | 'call'}`
export type IOSHostReply<T> = { result: T } | { error: { code: string; message: string; admission: 'rejected' | 'uncertain' } }
export interface IOSAgentClient {
  available(): boolean
  configure(binding: IOSOwnerBinding, label?: string): Promise<IOSHostState>
  state(binding: IOSOwnerBinding): Promise<IOSHostState>
  call<T>(binding: IOSOwnerBinding, id: string, channel: IOSHostChannel, args: readonly unknown[]): Promise<IOSHostReply<T>>
  stop(binding: IOSOwnerBinding): Promise<void>
  listen(binding: IOSOwnerBinding, wake: () => void): Promise<() => Promise<void>>
}
export class IOSAgentError extends Error {
  constructor(public readonly code: string, message: string) { super(message); this.name = 'IOSAgentError' }
}
export function iosHostFailure(cause: unknown): IOSAgentError {
  if (cause instanceof IOSAgentError) return cause
  const native = cause as { code?: unknown; message?: unknown } | null
  // Coded native failures have already passed the host's safe error boundary.
  // Uncoded exceptions may contain arbitrary bridge input and stay generic.
  return typeof native?.code === 'string' && /^[a-z][a-z0-9_]{0,79}$/.test(native.code)
    ? new IOSAgentError(native.code, typeof native.message === 'string' && native.message.trim() ? redactSecrets(native.message) : mobileWorkspaceText('ios.hostFailed'))
    : new IOSAgentError('host_failed', mobileWorkspaceText('ios.hostFailed'))
}
const invalid = () => new IOSAgentError('invalid_native_reply', mobileWorkspaceText('ios.hostReplyInvalid'))
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export function sameIOSBinding(a: IOSOwnerBinding | null, b: IOSOwnerBinding | null): boolean {
  return a === b || !!a && !!b && a.ownerId === b.ownerId && a.deviceId === b.deviceId && a.installationId === b.installationId
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid()
  return value as Record<string, unknown>
}
function sessionReply(value: unknown, binding: IOSOwnerBinding): IOSHostSession {
  const row = object(value)
  if (['agentUserId', 'sessionId', 'chatId'].some(key => typeof row[key] !== 'string' || !uuid.test(row[key] as string))
    || ['displayName', 'status', 'modelId'].some(key => typeof row[key] !== 'string')
    || row.lastActiveAt != null && typeof row.lastActiveAt !== 'string'
    || ['ownerId', 'deviceId', 'installationId'].some(key => row[key] !== undefined && row[key] !== binding[key as keyof IOSOwnerBinding])) throw invalid()
  return { agentUserId: row.agentUserId as string, sessionId: row.sessionId as string, chatId: row.chatId as string,
    displayName: row.displayName as string, status: row.status as string, modelId: row.modelId as string, lastActiveAt: row.lastActiveAt as string | null | undefined }
}
function stateReply(value: unknown, binding: IOSOwnerBinding): IOSHostState {
  const reply = object(value)
  if (reply.error && typeof reply.error === 'object') throw invalid()
  const statuses: readonly unknown[] = ['starting', 'ready', 'failed', 'stopped', 'interrupted']
  if (reply.ownerId !== binding.ownerId || reply.deviceId !== binding.deviceId || !statuses.includes(reply.status)
    || typeof reply.ready !== 'boolean' || typeof reply.taskTimeline !== 'boolean' || reply.ready && reply.status !== 'ready'
    || reply.taskTimeline && !reply.ready || !Array.isArray(reply.sessions)
    || reply.sessions.some((item: unknown) => !item || typeof item !== 'object' || Array.isArray(item))
    || reply.error !== null && typeof reply.error !== 'string' || reply.errorCode !== null && typeof reply.errorCode !== 'string') throw invalid()
  const project = reply.project == null ? null : object(reply.project)
  if (project && ['id', 'name', 'path'].some(key => typeof project[key] !== 'string')) throw invalid()
  const heartbeat = reply.lastHeartbeatAt ?? null
  if (heartbeat !== null && (typeof heartbeat !== 'number' || !Number.isFinite(heartbeat))) throw invalid()
  return { ownerId: binding.ownerId, deviceId: binding.deviceId, status: reply.status as IOSHostStatus,
    ready: reply.ready, taskTimeline: reply.taskTimeline, sessions: reply.sessions.map((row: unknown) => sessionReply(row, binding)),
    project: project as IOSHostState['project'], lastHeartbeatAt: heartbeat as number | null,
    error: reply.error as string | null, errorCode: reply.errorCode as string | null }
}
const native = registerPlugin<{
  configure(input: { expectedBinding: IOSOwnerBinding; device?: { label: string }; locale: SupportedLocale }): Promise<unknown>
  hostState(input: { expectedBinding: IOSOwnerBinding }): Promise<unknown>
  hostCall(input: { expectedBinding: IOSOwnerBinding; id: string; channel: IOSHostChannel; args: readonly unknown[] }): Promise<unknown>
  stopHost(input: { expectedBinding: IOSOwnerBinding }): Promise<unknown>
  addListener(name: 'hostState', listener: (event: unknown) => void): Promise<{ remove(): Promise<void> }>
}>('GuguAgent')
function available(): boolean { return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios' && Capacitor.isPluginAvailable('GuguAgent') }
function requireBinding(binding: IOSOwnerBinding): IOSOwnerBinding {
  if (!available()) throw new IOSAgentError('unavailable', mobileWorkspaceText('ios.hostUnavailable'))
  if (!uuid.test(binding.ownerId) || !uuid.test(binding.installationId) || binding.deviceId !== `phone-${binding.installationId}-${binding.ownerId}`) throw invalid()
  return { ownerId: binding.ownerId, deviceId: binding.deviceId, installationId: binding.installationId }
}

/** iOS-only wire. Auth delegation and Android credential configuration are absent. */
export const iosAgentClient: IOSAgentClient = {
  available,
  async configure(input, label) {
    const binding = requireBinding(input)
    if (label !== undefined && (!label.trim() || new TextEncoder().encode(label).length > 256)) throw invalid()
    return stateReply(await native.configure({ expectedBinding: binding, locale: getLocaleSnapshot().resolvedLocale, ...(label === undefined ? {} : { device: { label } }) }), binding)
  },
  async state(input) {
    const binding = requireBinding(input)
    return stateReply(await native.hostState({ expectedBinding: binding }), binding)
  },
  async call<T>(input: IOSOwnerBinding, id: string, channel: IOSHostChannel, args: readonly unknown[]) {
    const binding = requireBinding(input)
    if (!uuid.test(id)) throw new IOSAgentError('invalid_args', mobileWorkspaceText('ios.requestIdInvalid'))
    const reply = object(await native.hostCall({ expectedBinding: binding, id, channel, args }))
    const hasResult = Object.hasOwn(reply, 'result')
    if (hasResult === Object.hasOwn(reply, 'error')) throw invalid()
    if (hasResult) return { result: reply.result as T }
    const error = object(reply.error)
    if (typeof error.code !== 'string' || typeof error.message !== 'string' || !['rejected', 'uncertain'].includes(error.admission as string)) throw invalid()
    return { error: { code: error.code, message: error.message, admission: error.admission as 'rejected' | 'uncertain' } }
  },
  async stop(input) {
    const binding = requireBinding(input)
    if (Object.keys(object(await native.stopHost({ expectedBinding: binding }))).length !== 0) throw invalid()
  },
  async listen(input, wake) {
    const binding = requireBinding(input)
    const handle = await native.addListener('hostState', event => {
      if (event && typeof event === 'object' && !Array.isArray(event)) {
        const value = event as Record<string, unknown>
        if (value.ownerId === binding.ownerId && value.deviceId === binding.deviceId) wake()
      }
    })
    return () => handle.remove()
  },
}
