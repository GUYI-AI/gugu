import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import type { DeviceRpcError } from '@gugu/core/cloud/deviceRpcProtocol'
import type { DeviceActionOutcome } from '@gugu/core/cloud/deviceActionHost'
import type { PhoneDeviceInfo } from '../phone-device/nativePhoneActions'
import type { PhoneGroupGrants } from '../phone-device/phoneActionCatalog'
import type { phoneDeviceRow } from '../phone-device/phoneDeviceRow'

export const phoneAgentAvailable = () => Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('GuguAgent')

interface PhoneAgentState {
  ownerId?: string
  sessionId?: string
  status: 'idle' | 'running' | 'done' | 'failed' | 'cancelled' | 'interrupted'
  text?: string
  events: Array<{ type: string; name?: string; message?: string; text?: string; node?: string; arch?: string; platform?: string; result?: { details?: { ok?: boolean; code?: string } } }>
}

export interface PhoneAgentHostState {
  accountRevision?: string | null
  taskTimeline?: boolean
  project?: { id: string; name: string; path: string }
  ownerId?: string
  deviceId?: string
  status: 'starting' | 'ready' | 'failed' | 'stopped' | 'interrupted'
  ready: boolean
  lastHeartbeatAt?: number
  error?: string
  message?: string
  sessions: PhoneAgentSession[]
}

export interface PhoneAgentSession {
  agentUserId: string
  sessionId: string
  displayName: string
  status: string
  chatId: string
  modelId: string
  lastError?: string | null
  lastJobStatus?: string | null
  lastActiveAt?: string | null
}
export interface PhoneAgentHostCall {
  ownerId: string
  id: string
  channel: string
  args: unknown[]
}
export interface PhoneAgentHostReply { result?: unknown; error?: DeviceRpcError }

interface PhoneAgentHostConfig {
  ownerId: string
  deviceId: string
  installId: string
  deviceInfo: PhoneDeviceInfo
  supabaseUrl: string
  supabaseAnonKey: string
  accessToken: string
  refreshToken: string
  expiresAt?: number
  grants: PhoneGroupGrants
  deviceRow: ReturnType<typeof phoneDeviceRow>
}

export type RecordingFolder = 'Recordings' | 'Call Recordings'
export interface RecordingSyncStatus {
  supported: boolean
  permission: boolean
  notifications: boolean
  enabled: boolean
  configured: boolean
  folder: RecordingFolder
  target?: string
  failure?: string
}

export interface PhoneAgentWebAction {
  id: string
  ownerId: string
  sessionId: string
  action: string
  args: Record<string, unknown>
}

export const nativeAgent = registerPlugin<{
  configure(input: PhoneAgentHostConfig): Promise<PhoneAgentHostState>
  hostState(input: { ownerId: string }): Promise<PhoneAgentHostState>
  recordingSync(input: { ownerId: string; action: 'status' | 'permission' | 'start' | 'stop'; target?: string; folder?: RecordingFolder }): Promise<RecordingSyncStatus>
  hostCall(input: PhoneAgentHostCall): Promise<PhoneAgentHostReply>
  stopHost(input: { ownerId: string; clearCredentials?: boolean }): Promise<void>
  resumeAfterAccountClosure(input: { ownerId: string }): Promise<{ resumed: true }>
  addListener(event: 'webAction', listener: (request: PhoneAgentWebAction) => void): Promise<PluginListenerHandle>
  /** A frame batch this phone's session host pushes to a window this page opened on it (`localPhoneHostRoute`). */
  addListener(event: 'hostFrame', listener: (frame: { ownerId: string; payload: unknown }) => void): Promise<PluginListenerHandle>
  webActionResult(input: { ownerId: string; id: string; result: DeviceActionOutcome }): Promise<void>
  cancelSession(input: { ownerId: string; sessionId: string }): Promise<void>
  run(input: { ownerId: string; sessionId: string; prompt: string; baseUrl: string; apiKey: string; model: string }): Promise<{ accepted: boolean }>
  state(input: { ownerId: string }): Promise<PhoneAgentState>
  grants(input: { ownerId: string; calendar: boolean; groups?: PhoneGroupGrants }): Promise<void>
  cancel(input: { ownerId: string }): Promise<void>
  clear(input: { ownerId: string }): Promise<void>
}>('GuguAgent')
