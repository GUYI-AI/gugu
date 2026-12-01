/** Durable assistant App state. No device connection or wake action belongs here. */
export type AssistantPanelDomain = 'tasks' | 'schedules' | 'memory' | 'personality' | 'integrations'
  | 'voice-notes' | 'capabilities' | 'device-notes' | 'files' | 'skills'
type AssistantPanelOperation = 'save' | 'remove' | 'enable' | 'disable' | 'prepared' | 'error'
export type AssistantPanelItem = {
  assistant_user_id: string; owner_user_id: string; domain: AssistantPanelDomain; resource_key: string
  device_id: string | null; revision: string; data: Record<string, unknown>
  body_item_id: string | null; body_sha256: string | null; deleted_at: string | null
  observed_at: string | null; updated_at: string; stale_at?: string | null
  /** Missing provenance is deliberately not permission to recreate a legacy tombstone. */
  deletion_source?: 'panel' | 'runtime' | null; deletion_runtime_instance_id?: string | null
}
export type AssistantPanelSnapshot = {
  version: 1; revision: string; items: AssistantPanelItem[]
  application: { operationId: string; revision: string; domain: string; resourceKey: string; status: 'pending' | 'failed'; errorCode: string | null; terminal?: boolean }[]
}
export type AssistantPanelCommit = {
  operationId: string; domain: AssistantPanelDomain; key: string; expectedRevision: string
  operation: AssistantPanelOperation; data?: Record<string, unknown>; body?: { itemId: string; sha256: string }
  deviceId?: string | null; runtimeInstanceId?: string | null
}
export type AssistantPanelReceipt = { operationId: string; revision: string; status: 'pending' | 'failed' | 'applied' | 'superseded'; terminal?: boolean }
type AssistantPanelTransport = (name: string, args: Record<string, unknown>) => Promise<{
  data: unknown; error: { message: string; code?: string } | null; status?: number
}>

export class AssistantPanelError extends Error {
  constructor(readonly code: string, message: string, readonly resourceKey?: string, readonly domain?: string, readonly status?: number) { super(message); this.name = 'AssistantPanelError' }
}
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const revision = (value: unknown): value is string => typeof value === 'string' && /^\d+$/.test(value)
const nullableString = (value: unknown) => value === null || typeof value === 'string'
const domains: readonly string[] = ['tasks','schedules','memory','personality','integrations','voice-notes','capabilities','device-notes','files','skills']
const invalid = (): never => { throw new AssistantPanelError('invalid-response','Assistant panel data could not be read') }

function badPanelItemFields(item: Record<string, unknown>, ownerId: string, assistantId: string): boolean {
  return item.assistant_user_id !== assistantId || item.owner_user_id !== ownerId
    || !domains.includes(String(item.domain)) || typeof item.resource_key !== 'string' || !revision(item.revision) || !record(item.data)
    || !nullableString(item.device_id) || !nullableString(item.body_item_id) || !nullableString(item.body_sha256)
    || item.stale_at !== undefined && !nullableString(item.stale_at)
    || !nullableString(item.deleted_at) || !nullableString(item.observed_at) || typeof item.updated_at !== 'string'
}

function badPanelItemState(item: Record<string, unknown>): boolean {
  return item.deletion_source !== undefined && item.deletion_source !== null && !['panel','runtime'].includes(String(item.deletion_source))
    || item.deletion_runtime_instance_id !== undefined && !nullableString(item.deletion_runtime_instance_id)
    || item.deletion_source === 'runtime' && (typeof item.deletion_runtime_instance_id !== 'string' || !item.deletion_runtime_instance_id)
    || item.deletion_source !== 'runtime' && item.deletion_runtime_instance_id != null
    || item.deleted_at === null && item.deletion_source != null
    || (item.body_item_id !== null && item.body_sha256 === null)
    || (typeof item.body_sha256 === 'string' && !/^[0-9a-f]{64}$/.test(item.body_sha256))
}

function badPanelApplication(application: unknown): boolean {
  return !record(application) || !revision(application.revision) || typeof application.operationId !== 'string'
    || typeof application.domain !== 'string' || typeof application.resourceKey !== 'string'
    || !['pending','failed'].includes(String(application.status)) || !nullableString(application.errorCode)
    || application.terminal !== undefined && typeof application.terminal !== 'boolean'
}

export function parseAssistantPanelSnapshot(value: unknown, ownerId: string, assistantId: string): AssistantPanelSnapshot {
  if (!record(value) || value.version !== 1 || !revision(value.revision) || !Array.isArray(value.items) || !Array.isArray(value.application)) return invalid()
  for (const item of value.items) {
    if (!record(item) || badPanelItemFields(item, ownerId, assistantId) || badPanelItemState(item)) return invalid()
  }
  if (new Set(value.items.map((item: AssistantPanelItem) => `${item.domain}\0${item.resource_key}`)).size !== value.items.length) return invalid()
  for (const application of value.application) {
    if (badPanelApplication(application)) return invalid()
  }
  return value as AssistantPanelSnapshot
}

function assistantPanelItem(snapshot: AssistantPanelSnapshot, domain: AssistantPanelDomain, key: string): AssistantPanelItem | undefined {
  return snapshot.items.find(item => item.domain === domain && item.resource_key === key && !item.deleted_at)
}

/** Missing preparation and a successful empty read are different facts. */
export function assistantPanelCollection(snapshot: AssistantPanelSnapshot, domain: AssistantPanelDomain, deviceId?: string) {
  const key = deviceId ? `__collection__:${deviceId}` : '__collection__'
  const marker = assistantPanelItem(snapshot,domain,key)
  const items = snapshot.items.filter(item => item.domain === domain && !item.deleted_at
    && item.resource_key !== '__collection__' && !item.resource_key.startsWith('__collection__:')
    && (!deviceId || item.device_id === deviceId))
  if (marker && marker.data.state !== 'ready' && marker.data.state !== 'error') return invalid()
  return { items, state: marker?.stale_at || marker?.data.state === 'error' ? 'error' as const
    : marker?.data.state === 'ready' ? 'ready' as const : 'unprepared' as const }
}

export function createAssistantPanelClient(transport: AssistantPanelTransport, accountId: () => string | null) {
  async function request<T>(assistant: string, name: string, args: Record<string, unknown>, parse: (data: unknown, owner: string) => T): Promise<T> {
    const owner = accountId()
    if (!owner) throw new AssistantPanelError('signed-out','Not signed in')
    let answer: Awaited<ReturnType<AssistantPanelTransport>>
    try { answer = await transport(name,{ p_assistant: assistant,...args }) }
    catch (error) {
      if (accountId() !== owner) throw new AssistantPanelError('account-changed','Assistant panel account changed')
      if (error instanceof AssistantPanelError) throw error
      throw new AssistantPanelError('transport-failed','PANEL_TRANSPORT_FAILED')
    }
    if (accountId() !== owner) throw new AssistantPanelError('account-changed','Assistant panel account changed')
    if (answer.error) throw new AssistantPanelError(answer.error.code ?? 'unavailable',answer.error.message,undefined,undefined,answer.status)
    return parse(answer.data,owner)
  }
  const receipt = (data: unknown): AssistantPanelReceipt => {
    if (!record(data) || typeof data.operationId !== 'string' || !revision(data.revision)
      || !['pending','failed','applied','superseded'].includes(String(data.status))
      || data.terminal !== undefined && typeof data.terminal !== 'boolean') return invalid()
    return data as AssistantPanelReceipt
  }
  return {
    snapshot: (assistant: string) => request(assistant,'assistant_panel_snapshot',{},(data,owner) => parseAssistantPanelSnapshot(data,owner,assistant)),
    resource: (assistant: string, domain: AssistantPanelDomain, key: string) => request(assistant,'assistant_panel_resource',{
      p_domain: domain,p_resource_key: key,
    },(data,owner) => {
      if (!record(data) || data.version !== 1 || !('item' in data)) return invalid()
      if (data.item === null) return null
      return parseAssistantPanelSnapshot({ version: 1,revision: '0',items: [data.item],application: [] },owner,assistant).items[0]!
    }),
    commit: (assistant: string, change: AssistantPanelCommit) => request(assistant,'assistant_panel_commit',{
      p_operation_id: change.operationId,p_domain: change.domain,p_resource_key: change.key,p_expected_revision: change.expectedRevision,
      p_operation: change.operation,p_data: change.data ?? {},p_body_item_id: change.body?.itemId ?? null,p_body_sha256: change.body?.sha256 ?? null,
      p_device_id: change.deviceId ?? null,p_runtime_instance_id: change.runtimeInstanceId ?? null,
    },receipt),
  }
}
export type AssistantPanelClient = ReturnType<typeof createAssistantPanelClient>
