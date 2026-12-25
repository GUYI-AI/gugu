import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import type { DeviceRpcError } from '@gugu/core/cloud/deviceRpcProtocol'
import type { DeviceActionOutcome } from '@gugu/core/cloud/deviceActionHost'
import type { PhoneDeviceInfo } from '../phone-device/nativePhoneActions'
import type { PhoneGroupGrants } from '../phone-device/phoneActionCatalog'
import type { SupportedLocale } from '../../../shared/locale'
import type { phoneDeviceRow } from '../phone-device/phoneDeviceRow'

export const phoneAgentAvailable = () => Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('GuguAgent')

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
  /** The App language, for what the host itself says to the person. */
  language: SupportedLocale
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
  grants(input: { ownerId: string; calendar: boolean; groups?: PhoneGroupGrants }): Promise<void>
}>('GuguAgent')
