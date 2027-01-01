import { withAbortSignal, type AbortablePromiseLike } from './boundedOperation'
import type { DeviceServerDisk } from '../shared/types/deviceHost'
import { coreLogger } from '../log'

const log = coreLogger('device-registration')

export interface DeviceRegistrationInput {
  device_id: string
  machine_id: string
  tier: string
  label: string
  hostname: string
  platform: string
  capabilities: Record<string, unknown>
  session_digest?: unknown[]
  reserve_only?: boolean
  /** The row's own column; null: a server that cannot read its disk. `publishDeviceRow` fills it. */
  server_disk?: DeviceServerDisk | null
}

type RegistrationResponse = {
  data?: unknown
  error: { message: string; code?: string; details?: string | null } | null
}

export interface DeviceRegistrationClient {
  rpc(name: 'register_gugu_device', args: { p_device: DeviceRegistrationInput }): AbortablePromiseLike<RegistrationResponse>
}

/** PostgREST's answers for a token it does not accept (invalid, missing, expired). */
const REFUSED_TOKEN_CODES = new Set(['PGRST301', 'PGRST302', 'PGRST303'])

class DeviceRegistrationError extends Error {
  constructor(message: string, readonly code: string) {
    super(message)
    this.name = 'DeviceRegistrationError'
  }
}

function registrationPayload(input: DeviceRegistrationInput): DeviceRegistrationInput {
  return {
    device_id: input.device_id,
    machine_id: input.machine_id,
    tier: input.tier,
    label: input.label,
    hostname: input.hostname,
    platform: input.platform,
    capabilities: input.capabilities,
    ...(input.session_digest !== undefined ? { session_digest: input.session_digest } : {}),
    ...(input.reserve_only !== undefined ? { reserve_only: input.reserve_only } : {}),
    ...(input.server_disk !== undefined ? { server_disk: input.server_disk } : {}),
  }
}

/** The server derives ownership from auth.uid(); never forward a device row wholesale. */
export async function registerGuguDevice(
  client: DeviceRegistrationClient,
  input: DeviceRegistrationInput,
  options: { signal?: AbortSignal; expectedDeviceId?: string } = {},
): Promise<{ deviceId: string; created: boolean }> {
  const payload = registrationPayload(input)
  const request = client.rpc('register_gugu_device', { p_device: payload })
  const { data, error } = await (options.signal ? withAbortSignal(request, options.signal) : request)
  if (error) throw new DeviceRegistrationError(error.message, error.code ?? 'DEVICE_REGISTRATION_FAILED')
  if (!data || typeof data !== 'object' || Array.isArray(data)
    || !('device_id' in data) || typeof data.device_id !== 'string'
    || !data.device_id.trim() || data.device_id !== data.device_id.trim()
    || !('created' in data) || typeof data.created !== 'boolean') {
    throw new DeviceRegistrationError('Device registration returned no valid canonical identity', 'DEVICE_REGISTRATION_INVALID_RESPONSE')
  }
  if (options.expectedDeviceId !== undefined && data.device_id !== options.expectedDeviceId) {
    throw new DeviceRegistrationError('Device registration differs from the active device binding', 'DEVICE_REGISTRATION_IDENTITY_CHANGED')
  }
  return { deviceId: data.device_id, created: data.created }
}

/** Per device id: the registration (without its session digest) and the session digest this process last wrote, as JSON. */
export type PublishedDeviceRows = Map<string, { registration: string; sessionDigest: string | undefined }>

type DevicePresenceResult = {
  error: { message: string; code?: string } | null
  count?: number | null
}

export interface DeviceRowClient extends DeviceRegistrationClient {
  from(table: 'gugu_devices'): {
    update(value: { status: 'online'; last_seen_at: string; updated_at: string; session_digest?: unknown[]; server_disk?: DeviceServerDisk | null }, options: { count: 'exact' }): {
      eq(column: 'device_id', value: string): {
        not(column: 'capabilities->>runtimes', operator: 'is', value: null): AbortablePromiseLike<DevicePresenceResult>
      }
    }
  }
}

/** @@@disk-is-state: the row as written, and what every write carries beside `capabilities`. */
function moveHostState(input: DeviceRegistrationInput) {
  const { server_disk: disk, ...capabilities } = input.capabilities as Record<string, unknown> & { server_disk?: DeviceServerDisk }
  const state = capabilities.host_kind === 'server' ? { server_disk: disk ?? null } : {}
  return { row: { ...input, capabilities, ...state }, state }
}

/**
 * @@@device-row-once - the one heartbeat writer of a device row (desktop, server and both phone hosts).
 * A large body on every 30 s beat made the proxy buffer and reset register requests: the registration and
 * the session digest go over the wire only when their content differs from what this process last wrote;
 * an unchanged beat renews presence alone. A presence update that finds no row, or a row whose
 * capabilities were cleared, registers in full.
 *
 * @@@disk-is-state - a server's free disk bytes differ on almost every beat, so they are not part of the registration:
 * the callers put them in `capabilities`, and every write here moves them to the row's `server_disk` column (gugu-dev#2840).
 * ❌ Not `tunnel_active_at`: the cloud-computer controller still reads it from `capabilities`.
 *
 * @@@runtimes-unknown-keeps-the-row - registering writes `capabilities` whole. A desktop that has not yet found its agents
 * (no `runtimes`) only renews presence, so the row keeps the agents it lists; it registers, with none, only when there is no
 * row listing any. The first beat after they are found registers in full (gugu-dev#2902).
 */
export async function publishDeviceRow(
  client: DeviceRowClient,
  published: PublishedDeviceRows,
  input: DeviceRegistrationInput,
  options: { nowIso: string; signal?: AbortSignal; expectedDeviceId?: string },
): Promise<void> {
  const { row, state } = moveHostState(input)
  const { session_digest: digest, server_disk: _state, ...registrationOnly } = registrationPayload(row)
  const registration = JSON.stringify(registrationOnly)
  const sessionDigest = digest === undefined ? undefined : JSON.stringify(digest)
  const last = published.get(input.device_id)
  const runtimesKnown = input.capabilities.runtimes !== undefined
  try {
    if (last?.registration === registration || !runtimesKnown) {
      const presence = {
        status: 'online' as const,
        last_seen_at: options.nowIso,
        updated_at: options.nowIso,
        ...state,
        ...(digest !== undefined && sessionDigest !== last?.sessionDigest ? { session_digest: digest } : {}),
      }
      // The row counts only while its capabilities still list runtimes; the count comes back without reading the row.
      const request = client.from('gugu_devices').update(presence, { count: 'exact' }).eq('device_id', input.device_id)
        .not('capabilities->>runtimes', 'is', null)
      const { count, error } = await (options.signal ? withAbortSignal(request, options.signal) : request)
      if (error) throw new DeviceRegistrationError(error.message, error.code ?? 'DEVICE_PRESENCE_FAILED')
      if (count == null) throw new Error('device presence update returned no row count')
      if (count > 0) {
        if (last && last.registration === registration) published.set(input.device_id, { registration, sessionDigest: sessionDigest ?? last.sessionDigest })
        return
      }
      log.warn({ device: input.device_id.slice(-8) }, 'device presence update found no row with runtimes; registering in full')
    }
    await registerGuguDevice(client, runtimesKnown ? row : { ...row, capabilities: { ...row.capabilities, runtimes: [] } }, options)
    published.set(input.device_id, { registration, sessionDigest })
  } catch (error) {
    // A token the backend refused wrote nothing: what was published still stands, and the next beat with a renewed
    // token renews presence alone instead of sending the whole registration again.
    if (!(error instanceof DeviceRegistrationError && REFUSED_TOKEN_CODES.has(error.code))) published.delete(input.device_id)
    throw error
  }
}
