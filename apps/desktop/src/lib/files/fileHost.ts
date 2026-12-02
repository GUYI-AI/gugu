import { useEffect, useRef } from 'react'
import { isDeviceOnline } from '@gugu/core/shared/enums/deviceModels'
import { serverMachineNotices } from '@gugu/core/cloud/serverMachineHealth'
import { useDevicesStore } from '../../store/devicesContext'
import { readCachedDevices } from '../../store/devicesCache'
import { i18n } from '../../i18n'
import '../../i18n/registerSettingsCatalog'
import { UI_EVENTS } from '../uiEvents'
import { fileMetadata } from '../fileAccess'
import { chatFileMetadata } from '../fileMetadataReplica'
import { useReplica } from '../replica'
import { rendererLogger } from '../log'

const log = rendererLogger('file-host')

export type FileHost = { device: string; account: string }

/**
 * A project chat's file kept on the machine that sent this version (uploaded only when someone opens it): which machine
 * and whose account.
 * Null for every other file, and while unknown: it only says where the file is, so a failed read draws nothing.
 */
export function useFileHost(itemId: string | null): FileHost | null {
  const reading = useReplica(chatFileMetadata, itemId ? [itemId, null] : null)
  if (reading.state !== 'value') return null
  const metadata = reading.value
  return metadata.status === 'ready' && metadata.revision.source === 'local' && metadata.revision.host_device_id && metadata.revision.host_account_id
    ? { device: metadata.revision.host_device_id, account: metadata.revision.host_account_id }
    : null
}

/**
 * The machine that keeps a version, while it cannot hand it over: off, or (`outdated`) one of this account's machines whose
 * Gugu is too old for this desktop. Its name (`''` when it has none), and the version that is waiting on it.
 */
export type UnreadableHolder = { machine: string; deviceId: string; itemId: string; version?: number; outdated?: true }

/**
 * After a read failed: whether it is because the machine that keeps this version cannot hand it over right now. Offline is
 * read afresh from the resolver (never a state remembered from earlier); outdated is the device list's own "Needs an update"
 * (`serverMachineNotices`), so the two say the same thing. That machine, or null.
 */
export async function unreadableHolder(itemId: string, version?: number): Promise<UnreadableHolder | null> {
  const file = await fileMetadata(itemId, version).catch(() => null)
  if (file?.status !== 'ready' || file.revision.source !== 'local' || !file.revision.host_device_id) return null
  const deviceId = file.revision.host_device_id
  const device = readCachedDevices().find((row) => row.device_id === deviceId)
  const outdated = file.revision.host_online !== false && !!device && serverMachineNotices(device.capabilities).some((notice) => notice.kind === 'server-too-old')
  if (file.revision.host_online !== false && !outdated) return null
  return { machine: file.revision.host_label?.trim() ?? '', deviceId, itemId, ...(version === undefined ? {} : { version }), ...(outdated ? { outdated: true as const } : {}) }
}

/** What a reader is told about that machine, wherever the file was opened from. */
export const holderText = ({ machine, outdated }: { machine: string; outdated?: true }) => {
  const name = machine || i18n.t('attachmentView.holderMachine', { ns: 'messaging' })
  return outdated
    ? `${name} · ${i18n.t('devices.notice.serverTooOldHint', { ns: 'settings' })}`
    : i18n.t('attachmentView.holderOffline', { ns: 'messaging', machine: name })
}

/** A teammate's machine is in no device list of this account: the resolver, which answers any reader, is asked again this often. */
const HOLDER_ASK_MS = 15_000
type Waiter = { itemId: string; version?: number; back: () => void }
/** One question per machine, however many files wait on it. */
const asking = new Map<string, Set<Waiter>>()
function askUntilBack(deviceId: string, waiter: Waiter): () => void {
  let waiters = asking.get(deviceId)
  if (!waiters) {
    const all = waiters = new Set()
    asking.set(deviceId, all)
    const timer = setInterval(() => {
      const [first] = all
      if (!first) return clearInterval(timer)
      if (document.visibilityState === 'hidden') return
      fileMetadata(first.itemId, first.version).then((file) => {
        if (file.status === 'ready' && file.revision.source === 'local' && file.revision.host_online === true) [...all].forEach((w) => w.back())
      }, (error: unknown) => log.warn({ deviceId, error: String(error) }, 'whether the machine is back is unknown'))
    }, HOLDER_ASK_MS)
  }
  waiters.add(waiter)
  return () => { waiters.delete(waiter); if (!waiters.size) asking.delete(deviceId) }
}

/**
 * When the machine a read waits on is back, what waits reads again by itself. One of this account's machines: its device
 * list sees it go from off to on. A teammate's: the resolver is asked again, for the version that waits on it.
 */
export function useHolderBack(holder: { deviceId: string; itemId?: string; version?: number } | null, onBack: () => void) {
  const { devices } = useDevicesStore()
  const back = useRef(onBack)
  useEffect(() => { back.current = onBack })
  const seenOff = useRef(false)
  const deviceId = holder?.deviceId ?? null, itemId = holder?.itemId, version = holder?.version
  const mine = devices.some((device) => device.device_id === deviceId)
  useEffect(() => {
    if (!deviceId || !mine) { seenOff.current = false; return }
    const online = devices.some((device) => device.device_id === deviceId && isDeviceOnline(device.status))
    if (!online) { seenOff.current = true; return }
    if (seenOff.current) { seenOff.current = false; back.current() }
  }, [devices, deviceId, mine])
  useEffect(() => deviceId && itemId && !mine ? askUntilBack(deviceId, { itemId, version, back: () => back.current() }) : undefined, [deviceId, itemId, version, mine])
}

export const openFileStorageSettings = () => window.dispatchEvent(new CustomEvent(UI_EVENTS.openSettings, { detail: { section: 'files' } }))
