import { useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { deviceAcceptsWork } from '@gugu/core/cloud/cloudComputer'
import { isPhoneDevice } from '@gugu/core/cloud/devices'
import { ListRow } from '@/components/ui/ListRow'
import { Check, Folder } from '@/lib/icons'
import { useReplica, valueOf } from '@/lib/replica'
import { myMounts, useGroupMounts } from '@/lib/groups/groupMounts'
import { useDevicesStore } from '@/store/devicesContext'
import { basenameFromAnyPath, shortHome } from '@shared/path-name'
import { NEW_SESSION_DRAFT_KEY } from '@renderer/features/sessions/composer-drafts'
import { rememberGroupFolder, useGroupFolderMemory } from '@renderer/features/sessions/group-agent-folder'
import { rendererLogger } from '@/lib/log'
import { defaultCreateMachine, type CreateMachine } from '../../components/session-watch/create-target'
import { useMachineLabel } from '../../components/session-watch/useMachineLabel'
import { PhoneComposerSheet } from '../composer/PhoneComposerControls'

type FolderPlace = { deviceId: string; path: string }

const placeKey = (place: FolderPlace) => `${place.deviceId}\u0000${place.path}`

/** The folder menu of a new task: the places offered, the chosen one checked. */
function useFolderMenu(places: readonly FolderPlace[]) {
  const { t } = useTranslation('mobileCreateControls')
  const { devices } = useDevicesStore()
  const { label: machineLabel } = useMachineLabel()
  const [chosenKey, setChosenKey] = useState<string | null>(null)
  const [anchor, setAnchor] = useState<RefObject<HTMLButtonElement | null> | null>(null)
  const chosen = places.find((place) => placeKey(place) === chosenKey) ?? places[0] ?? null
  const open = !!anchor
  const overlay = open ? (
    <PhoneComposerSheet open anchor={anchor ?? undefined} title={t('folder')} testId="phone-task-folder-card" onClose={() => setAnchor(null)}>
      <div className="flex flex-col py-1" role="radiogroup">
        {places.map((place) => {
          const row = devices.find((one) => one.device_id === place.deviceId)
          return (
            <ListRow key={placeKey(place)} mobile data-testid="phone-task-folder" title={basenameFromAnyPath(place.path) || place.path}
              selected={chosen === place} onClick={() => { setChosenKey(placeKey(place)); setAnchor(null) }}
              leading={<Folder className="size-4" />}
              subtitle={`${row ? machineLabel(row) : place.deviceId}: ${shortHome(place.path)}`}
              trailing={chosen === place ? <Check className="size-4" /> : null} />
          )
        })}
      </div>
    </PhoneComposerSheet>
  ) : null
  return { chosen, control: { open, onFolder: setAnchor }, overlay }
}

/**
 * The folder a task created in a group starts in: one of my folders mounted on this group (any of my devices), the first
 * until another is chosen. It decides the device and is sent as the directory. A group with no folder has nowhere to
 * start one (`missing`, owner 12-04): never the device's task workspace. Not in a group (`chatId` null) = null.
 */
function usePhoneGroupTaskFolder(chatId: string | null) {
  const { devices } = useDevicesStore()
  const reading = useGroupMounts(chatId)
  const mounts = valueOf(reading) ?? []
  const menu = useFolderMenu(mounts)
  const chosen = menu.chosen
  const device = chosen ? devices.find((row) => row.device_id === chosen.deviceId) : undefined
  const machine: CreateMachine | undefined = device && chosen
    ? { device, localProjectId: null, path: chosen.path, available: deviceAcceptsWork(device) }
    : undefined
  if (!chatId) return null
  const missing = reading.state === 'value' && !mounts.length
  return { machine, missing, control: menu.control, overlay: menu.overlay }
}

/**
 * The folder a task created outside a group starts in, on the computer it runs on (owner 12-04: every Agent is born with a
 * folder, no 「不用文件夹」): the folder last used for a new Agent (the desktop New Agent page's memory, shared), then
 * that computer's mounted folders, oldest first. A computer with none has nowhere to start one (`missing`); the person
 * chooses or makes one on the computer. A task on the phone itself has no folder: null.
 */
function usePhoneHomeTaskFolder(machine: CreateMachine | undefined, remembered: { deviceId: string; path?: string } | null | undefined, memoryKnown: boolean) {
  const reading = useReplica(myMounts, [])
  const deviceId = machine && !isPhoneDevice(machine.device) ? machine.device.device_id : null
  const mounted = [...(valueOf(reading) ?? [])].filter((mount) => mount.deviceId === deviceId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const places: FolderPlace[] = [
    ...(deviceId && remembered?.path && remembered.deviceId === deviceId ? [{ deviceId, path: remembered.path }] : []),
    ...mounted.map(({ deviceId: on, path }) => ({ deviceId: on, path })),
  ].filter((place, index, all) => all.findIndex((other) => placeKey(other) === placeKey(place)) === index)
  const menu = useFolderMenu(places)
  if (!deviceId) return null
  const known = reading.state !== 'unknown' && memoryKnown
  return { path: menu.chosen?.path ?? null, missing: known && !places.length, control: menu.control, overlay: menu.overlay }
}

/**
 * Where a new task starts, in a group or not: the computers it may run on, the one it runs on, and its folder there.
 * In a group the folder decides the computer; outside one the person picks the computer (by default the one of the
 * folder last used) and the folder follows. `missing` names the line to show when there is no folder to start in.
 */
export function useNewTaskPlace(chatId: string | null, rows: readonly CreateMachine[], pickedDeviceId: string | null) {
  const group = usePhoneGroupTaskFolder(chatId)
  const { memory } = useGroupFolderMemory(NEW_SESSION_DRAFT_KEY)
  const remembered = memory.state === 'value' && !memory.error ? memory.value : undefined
  const rememberedDevice = remembered?.path ? remembered.deviceId : null
  const startOn = rows.some((row) => row.device.device_id === rememberedDevice && row.available) ? rememberedDevice : defaultCreateMachine(rows)
  const machine = group ? group.machine : rows.find((row) => row.device.device_id === (pickedDeviceId ?? startOn))
  const home = usePhoneHomeTaskFolder(group ? undefined : machine, remembered, memory.state !== 'unknown')
  const cwd = (group ? group.machine?.path : home?.path) ?? undefined
  return {
    choices: group ? (group.machine ? [group.machine] : []) : rows,
    machine,
    cwd,
    control: group?.control ?? home?.control,
    overlay: group?.overlay ?? home?.overlay,
    missing: group?.missing ? 'groupNoFolder' as const : home?.missing ? 'homeNoFolder' as const : null,
    /**
     * A group's computer must take work; outside one, a computer needs its folder (the phone itself needs none) or is
     * known to have none (`missing`: the page then says so where the composer was, ❌ 「没有可用的机器」).
     */
    usable: !!machine && (group ? machine.available : !home || !!cwd || home.missing),
    /** The folder this Agent started in is the next one's default, on the desktop's New Agent page too. */
    remember: (ownerId: string | null, deviceId: string) => {
      if (group || !home || !cwd || !ownerId) return
      void rememberGroupFolder(ownerId, NEW_SESSION_DRAFT_KEY, { deviceId, path: cwd }).catch((error: unknown) => {
        rendererLogger('phone-create').warn({ error }, 'could not remember the folder')
      })
    },
  }
}
