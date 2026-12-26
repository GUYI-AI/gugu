import { permanentlyRemove } from './agentIdentityRemoval'
import { parseSessionBootFailures } from '../shared/sessionBootTasks'
import { parseVersionRequestOutcome } from '../shared/serverVersionOutcome'
import { isImplicitSessionHomeProjectId } from '../shared/sessionProject'
import { normalizeDeviceActionsSummary } from '../shared/deviceActions'
import { parseMachineLimitRefusal, type MachineLimitRefusal } from './machineLimit'
import { opensAsStoredText, WORKSPACE_TEXT_MAX_BYTES } from '../shared/workspaceUpload.mjs'
import { isDeviceOnline } from '../shared/enums/deviceModels'
import { parseAgentStatusView } from '../shared/agentStatus'
import type {
  Device,
  DeviceCapabilities,
  DeviceSessionSummary,
  DeviceStatus,
} from '../shared/types/chat'
import type { DeviceServerDisk, DeviceServerRollback, DeviceServerUpdate } from '../shared/types/deviceHost'

type DeviceQueryResult = { data: unknown; error: { message: string } | null }
interface OrderedDeviceQuery {
  order(column: string, options: { ascending: boolean }): PromiseLike<DeviceQueryResult>
}

export interface DeviceTableClient {
  from(table: 'gugu_devices'): {
    select(columns: string): {
      eq(column: 'user_id', value: string): OrderedDeviceQuery & {
        in(column: 'device_id', values: readonly string[]): OrderedDeviceQuery
      }
    }
  }
}

// Explicit renames use the owner-scoped RPC, which advances the marker the heartbeat trigger preserves.
export interface DeviceRpcClient {
  rpc(
    fn: 'rename_device' | 'remove_device',
    args: Record<string, unknown>,
  ): PromiseLike<{ error: { message: string } | null }>
}

/** #6264 被移除的 server 收到此心跳错误，直到账号在该机重新登录。 */
export const DEVICE_REMOVED_PREFIX = 'DEVICE_REMOVED'

export function isDeviceRemovedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  return message.includes(DEVICE_REMOVED_PREFIX)
}

function validatedDeviceLabel(label: string): string {
  const trimmed = label.trim()
  if (!trimmed) throw new Error('设备名不能为空')
  return trimmed
}

export async function renameDevice(
  client: DeviceRpcClient,
  deviceId: string,
  label: string,
): Promise<void> {
  const trimmed = validatedDeviceLabel(label)
  const { error } = await client.rpc('rename_device', { p_device_id: deviceId, p_label: trimmed })
  if (error) throw new Error(error.message)
}

interface DeviceLabelUpdate {
  eq(column: 'device_id', value: string): DeviceLabelUpdate
  is(column: 'label_customized_at', value: null): DeviceLabelUpdate
  neq(column: 'label', value: string): DeviceLabelUpdate
  select(columns: 'device_id'): PromiseLike<DeviceQueryResult>
}

export interface DeviceLabelClient {
  from(table: 'gugu_devices'): {
    update(value: { label: string; label_customized_at: string; updated_at: string }): DeviceLabelUpdate
  }
}

/**
 * The ownership policy and marker check apply to the same update, so a concurrent manual rename wins.
 * PostgreSQL's `now` sets the marker for the label-preservation trigger. An equal label stays unmarked.
 */
export async function adoptDeviceName(client: DeviceLabelClient, deviceId: string, name: string): Promise<boolean> {
  const label = validatedDeviceLabel(name)
  const { data, error } = await client.from('gugu_devices')
    .update({ label, label_customized_at: 'now', updated_at: 'now' })
    .eq('device_id', deviceId)
    .is('label_customized_at', null)
    .neq('label', label)
    .select('device_id')
  if (error) throw new Error(error.message)
  return Array.isArray(data) && data.length === 1
}

/** #6264 远程隧道等待期间查询当前账号最近一次机器数量上限拒绝。 */
export interface MachineLimitRefusalRpcClient {
  rpc(fn: 'my_recent_machine_limit_refusal', args: { p_since: string }): PromiseLike<{ data: unknown; error: { message: string } | null }>
}

export async function recentMachineLimitRefusal(
  client: MachineLimitRefusalRpcClient,
  sinceIso: string,
): Promise<(MachineLimitRefusal & { hostname: string | null }) | null> {
  const { data, error } = await client.rpc('my_recent_machine_limit_refusal', { p_since: sinceIso })
  if (error) throw new Error(error.message)
  const refusal = parseMachineLimitRefusal(data)
  if (!refusal) return null
  const hostname = (data as { hostname?: unknown }).hostname
  return { ...refusal, hostname: typeof hostname === 'string' && hostname ? hostname : null }
}

export async function removeDevice(
  client: DeviceRpcClient,
  deviceId: string,
  options: { cascade?: boolean } = {},
): Promise<void> {
  await permanentlyRemove({ client, deviceId, cascade: options.cascade })
}

// @@@1962 Always scope the query to its owner, including when tests use a shared service-role client.
// A phone is a run target only once it reports the native host capability and an available harness.
export async function listDevices(
  client: DeviceTableClient,
  ownerId: string,
  options: { includePhones?: boolean; /** Only these rows (a device_changed revision names the one that changed). */ deviceIds?: readonly string[] } = {},
): Promise<Device[]> {
  if (!ownerId) throw new Error('listDevices requires ownerId (refuse to list devices without an owner scope)')
  const owned = client
    .from('gugu_devices')
    .select('device_id, label, hostname, platform, status, last_seen_at, created_at, capabilities:device_list_capabilities, machine_id, tier, session_digest')
    .eq('user_id', ownerId)
  const { data, error } = await (options.deviceIds ? owned.in('device_id', options.deviceIds) : owned)
    .order('last_seen_at', { ascending: false })
  if (error) throw new Error(error.message)

  if (!Array.isArray(data)) throw new Error('Device list response must be an array')
  const devices = data.map((row) => normalizeDeviceRow(row))
  return options.includePhones ? devices : devices.filter(isAgentHostDevice)
}

/** Device kind and host availability are independent: a phone can also host agents. */
export function isPhoneDevice(device: Pick<Device, 'capabilities'>): boolean {
  return device.capabilities.host_kind === 'phone'
}

/** Which attachments a device's agent opens: every kind, or on an iPhone text only, or none from an App before it could. */
export type OpenedFiles = 'all' | 'text' | 'none'
export function agentOpensFiles(device: Pick<Device, 'capabilities' | 'platform'>): OpenedFiles {
  if (!isPhoneDevice(device) || device.platform !== 'ios') return 'all'
  return device.capabilities.text_attachments === 1 ? 'text' : 'none'
}
export function opensFile(opened: OpenedFiles, file: { name: string; type?: string; size?: number }): boolean {
  return opened === 'all' || (opened === 'text' && (file.size ?? 0) <= WORKSPACE_TEXT_MAX_BYTES && opensAsStoredText(file.name, file.type, file.size ?? 0))
}

export function isAgentHostDevice(device: Pick<Device, 'capabilities'>): boolean {
  return !isPhoneDevice(device)
    || (typeof device.capabilities.host_runtime_capability === 'number'
      && device.capabilities.host_runtime_capability > 0 && device.capabilities.runtimes.length > 0)
}

export function normalizeDeviceRow(value: unknown): Device {
  if (!value || typeof value !== 'object') throw new Error('Device row is missing')
  const row = value as Record<string, unknown>
  const status = normalizeDeviceStatus(row.status)
  return {
    device_id: requiredText(row.device_id, 'device_id'),
    label: requiredText(row.label, 'label'),
    hostname: requiredText(row.hostname, 'hostname'),
    platform: requiredText(row.platform, 'platform'),
    status,
    last_seen_at: requiredText(row.last_seen_at, 'last_seen_at'),
    capabilities: normalizeDeviceCapabilities(row.capabilities),
    // 老行缺 machine_id 时展示层按 device_id 归类。
    machine_id: typeof row.machine_id === 'string' && row.machine_id ? row.machine_id : null,
    // Keep creation time if reported, to distinguish a replacement installation.
    ...(typeof row.created_at === 'string' && row.created_at ? { created_at: row.created_at } : {}),
    ...(typeof row.tier === 'string' && row.tier ? { tier: row.tier } : {}),
    session_digest: normalizeSessionDigest(row.session_digest),
    // @@@5912 以库返回的 status 为准，时间戳只用于展示。
    is_online: isDeviceOnline(status)
  }
}

/** 无效会话状态只丢弃该读数，仍保留会话摘要。 */
function digestStatusOf(raw: unknown): Pick<DeviceSessionSummary, 'status'> {
  if (raw === undefined) return {}
  try { return { status: parseAgentStatusView(raw) } }
  catch { return {} }
}

export function normalizeSessionDigest(value: unknown): DeviceSessionSummary[] {
  if (!Array.isArray(value)) return []
  const out: DeviceSessionSummary[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const sessionId = typeof row.conversationId === 'string' ? row.conversationId : ''
    const title = typeof row.title === 'string' ? row.title : ''
    if (!sessionId || !title) continue
    out.push({
      ...normalizeDigestRuntime(row),
      conversationId: sessionId,
      projectId: typeof row.projectId === 'string' ? row.projectId : '',
      projectName: !isImplicitSessionHomeProjectId(typeof row.projectId === 'string' ? row.projectId : null) && typeof row.projectName === 'string' ? row.projectName : '',
      title,
      harness: typeof row.harness === 'string' ? row.harness : 'unknown',
      agentStatus: typeof row.agentStatus === 'string' ? row.agentStatus : null,
      // 新宿主才带读数;缺席不补(读侧退回 `agentStatus`)。坏的一条丢读数不丢会话:这一列是附加信息。
      ...digestStatusOf(row.status),
      lastInteractedAt: typeof row.lastInteractedAt === 'string' ? row.lastInteractedAt : null,
      supported: row.supported !== false,
      ...normalizeDigestPresentation(row),
    })
  }
  return out
}

function normalizeDigestRuntime(row: Record<string, unknown>): Pick<
  DeviceSessionSummary, 'nativeInputVersion' | 'nativeInputIdentity' | 'nativeInputSteering' | 'runtime'
> {
  return {
    ...((row.nativeInputVersion === 1 || row.nativeInputVersion === 2) ? { nativeInputVersion: row.nativeInputVersion } : {}),
    ...(row.nativeInputIdentity === true ? { nativeInputIdentity: true as const } : {}),
    ...(row.nativeInputSteering === true ? { nativeInputSteering: true as const } : {}),
    ...(row.runtime === 'acp' || row.runtime === 'pty' || row.runtime === 'unknown' ? { runtime: row.runtime } : {}),
  }
}

function normalizeDigestPresentation(row: Record<string, unknown>): Pick<
  DeviceSessionSummary, 'isPinned' | 'isPinnedToSidebar' | 'unseen' | 'parentConversationId' | 'bornInChatId' | 'agentUserId'
> {
  return {
    // 老宿主可能未报告这些状态。缺席与 false 或 null 含义不同。
    ...(typeof row.isPinned === 'boolean' ? { isPinned: row.isPinned } : {}),
    ...(typeof row.isPinnedToSidebar === 'boolean' ? { isPinnedToSidebar: row.isPinnedToSidebar } : {}),
    ...(typeof row.unseen === 'boolean' ? { unseen: row.unseen } : {}),
    ...(typeof row.parentConversationId === 'string' ? { parentConversationId: row.parentConversationId } : {}),
    ...(row.bornInChatId === null || (typeof row.bornInChatId === 'string' && row.bornInChatId.trim()) ? { bornInChatId: row.bornInChatId } : {}),
    ...(typeof row.agentUserId === 'string' || row.agentUserId === null ? { agentUserId: row.agentUserId } : {}),
  }
}

function normalizeDeviceCapabilities(value: unknown): DeviceCapabilities {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { terminals: [], runtimes: [], host_runtime_capability: 0 }
  }
  const row = value as Record<string, unknown>
  const updateOutcome = parseVersionRequestOutcome(row.server_update_outcome)
  const bootFailures = parseSessionBootFailures(row.server_boot_failures)
  const actions = normalizeDeviceActionsSummary(row.actions)
  return {
    ...normalizeReportedRuntime(row),
    ...normalizeReportedHostEnvironment(row),
    ...(row.assistant_home_setup === 1 ? { assistant_home_setup: 1 as const } : {}),
    ...(row.task_annotations === 1 ? { task_annotations: 1 as const } : {}),
    ...(row.text_attachments === 1 ? { text_attachments: 1 as const } : {}),
    ...(row.attention_events === 1 ? { attention_events: 1 as const } : {}),
    ...(row.folder_watch === 1 ? { folder_watch: 1 as const } : {}),
    ...(row.server_confirmed_restart === true ? { server_confirmed_restart: true as const } : {}),
    ...(bootFailures.length ? { server_boot_failures: bootFailures } : {}),
    ...normalizeServerUpdate(row.server_update),
    ...(updateOutcome ? { server_update_outcome: updateOutcome } : {}),
    ...normalizeServerDisk(row.server_disk),
    ...normalizeServerRollback(row.server_rollback),
    ...normalizeDeviceConnection(row),
    ...(actions ? { actions } : {}),
  }
}

function normalizeReportedRuntime(row: Record<string, unknown>): Pick<
  DeviceCapabilities, 'terminals' | 'runtimes' | 'host_runtime_capability' | 'app_version' | 'published_desktop_version'
> {
  return {
    terminals: Array.isArray(row.terminals)
      ? row.terminals.filter((terminal): terminal is string => typeof terminal === 'string' && terminal.length > 0)
      : [],
    runtimes: Array.isArray(row.runtimes)
      ? row.runtimes.filter((runtime): runtime is string => typeof runtime === 'string' && runtime.length > 0)
      : [],
    // @@@host-runtime-capability (#647) - old hosts omit the field → 0 (treated as behind every critical level).
    host_runtime_capability:
      typeof row.host_runtime_capability === 'number' && Number.isFinite(row.host_runtime_capability)
        ? row.host_runtime_capability
        : 0,
    // @@@fleet-version (#663) - old hosts omit the field → undefined (UI shows 版本未知).
    app_version:
      typeof row.app_version === 'string' && row.app_version.length > 0 ? row.app_version : undefined,
    published_desktop_version: typeof row.published_desktop_version === 'string' ? row.published_desktop_version : undefined,
  }
}

function normalizeReportedHostEnvironment(row: Record<string, unknown>): Pick<
  DeviceCapabilities, 'host_kind' | 'os_name' | 'arch' | 'home_dir' | 'runs_as_root' | 'assistant_home'
> {
  return {
    // #6264 老宿主不报这几项 ⇒ 缺席(界面退回平台名、不显示升级状态),❌ 补默认值冒充事实。
    ...(row.host_kind === 'server' || row.host_kind === 'desktop' || row.host_kind === 'phone' ? { host_kind: row.host_kind } : {}),
    ...(typeof row.os_name === 'string' && row.os_name ? { os_name: row.os_name.slice(0, 80) } : {}),
    ...(typeof row.arch === 'string' && row.arch ? { arch: row.arch.slice(0, 32) } : {}),
    // 截断的路径是另一个路径:太长就当没报,❌ 切一截冒充。
    ...(typeof row.home_dir === 'string' && row.home_dir && row.home_dir.length <= 4096 ? { home_dir: row.home_dir } : {}),
    ...(row.runs_as_root === true ? { runs_as_root: true } : {}),
    ...(row.assistant_home === true ? { assistant_home: true } : {}),
  }
}

function normalizeDeviceConnection(row: Record<string, unknown>): Pick<
  DeviceCapabilities, 'remote_protocol' | 'min_client_protocol' | 'connect_via' | 'tunnel_relay' | 'tunnel_active_at'
> {
  return {
    ...(isPositiveInt(row.remote_protocol) ? { remote_protocol: row.remote_protocol } : {}),
    ...(isPositiveInt(row.min_client_protocol) ? { min_client_protocol: row.min_client_protocol } : {}),
    ...(row.connect_via === 'ssh' || row.connect_via === 'tunnel' ? { connect_via: row.connect_via } : {}),
    ...(row.tunnel_relay === 'frp' ? { tunnel_relay: 'frp' as const } : {}),
    ...(typeof row.tunnel_active_at === 'string' && row.tunnel_active_at.length <= 40 && Number.isFinite(Date.parse(row.tunnel_active_at))
      ? { tunnel_active_at: row.tunnel_active_at }
      : {}),
  }
}

const isPositiveInt = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0

function normalizeServerDisk(value: unknown): { server_disk?: DeviceServerDisk } {
  if (!value || typeof value !== 'object') return {}
  const row = value as Record<string, unknown>
  const free = row.free_bytes
  const total = row.total_bytes
  if (typeof free !== 'number' || typeof total !== 'number' || !Number.isFinite(free) || !Number.isFinite(total)) return {}
  if (free < 0 || total <= 0 || free > total) return {}
  return { server_disk: { free_bytes: free, total_bytes: total } }
}

function normalizeServerRollback(value: unknown): { server_rollback?: DeviceServerRollback } {
  if (!value || typeof value !== 'object') return {}
  const row = value as Record<string, unknown>
  if (typeof row.version !== 'string' || !row.version || typeof row.restored !== 'string' || !row.restored) return {}
  return { server_rollback: { version: row.version.slice(0, 64), restored: row.restored.slice(0, 64) } }
}

function normalizeServerUpdate(value: unknown): { server_update?: DeviceServerUpdate } {
  if (!value || typeof value !== 'object') return {}
  const row = value as Record<string, unknown>
  if (row.state !== 'idle' && row.state !== 'downloading' && row.state !== 'ready' && row.state !== 'switching' && row.state !== 'failed') return {}
  if (typeof row.version !== 'string' || !row.version) return {}
  const count = row.busy_agents
  const outcome = parseVersionRequestOutcome(row.lastOutcome)
  return { server_update: { state: row.state, version: row.version.slice(0, 64),
    ...(outcome ? { lastOutcome: outcome } : {}),
    ...(row.scope === 'account' || row.scope === 'supervisor' ? { scope: row.scope } : {}),
    ...(row.reason === 'boot-failed' ? { reason: row.reason } : {}),
    ...(typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? { busy_agents: count } : {}) } }
}

// @@@5912 设备在线只有一处判据(isDeviceOnline),它吃的是这个枚举 —— 所以解析也只留一处。
// 认不出的值响亮抛错,❌ 别当 offline 咽下去:那会把一列坏数据显示成「这台机器关着」。
export function normalizeDeviceStatus(value: unknown): DeviceStatus {
  if (value === 'online' || value === 'offline') return value
  throw new Error(`Invalid device status: ${String(value)}`)
}

function requiredText(value: unknown, field: string): string {
  if (typeof value === 'string' && value.length > 0) return value
  throw new Error(`Device row is missing ${field}`)
}
