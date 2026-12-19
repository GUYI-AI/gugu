import { useRef, useState } from 'react'
import { isPhoneDevice } from '@gugu/core/cloud/devices'
import { valueOf } from '@/lib/replica'
import { mountFolder, useAgentCreationMounts } from '@/lib/groups/groupMounts'
import { NEW_SESSION_DRAFT_KEY } from '@renderer/features/sessions/composer-drafts'
import { agentFolderPlaces, agentHasFolder, defaultFolder, sameFolder, usableFirst } from '@renderer/features/sessions/agent-folder-default'
import { rememberGroupFolder, useGroupFolderMemory } from '@renderer/features/sessions/group-agent-folder'
import { rendererLogger } from '@/lib/log'
import type { CreateMachine } from '../../components/session-watch/create-target'
import { useMachineLabel } from '../../components/session-watch/useMachineLabel'
import { PhoneTaskPlaceMenu } from './PhoneTaskPlaceMenu'
import { folderCollisionParent, folderName, isPhone, placeKey, type FolderPlace, type Place } from './phone-task-place'

/** The place chosen: the one picked while it can still be used, else the default folder, else a phone that can work. */
function chosenPlace(offered: readonly Place[], picked: Place | undefined, usable: (place: Place) => boolean, fallback: FolderPlace | null | undefined): Place | null {
  if (picked) return picked
  if (fallback) return { folder: fallback }
  const phone = offered.find((place) => isPhone(place) && usable(place))
  return phone ?? null
}

function startLocation(chosen: Place | null, rowOf: (deviceId: string) => CreateMachine | undefined) {
  if (!chosen) return { machine: undefined, cwd: undefined, placeReady: false }
  if (isPhone(chosen)) return { machine: chosen.phone, cwd: undefined, placeReady: true }
  const { deviceId, path } = chosen.folder
  return { machine: rowOf(deviceId), cwd: path, placeReady: !!path }
}

/** The desktop's decision (agentHasFolder): a phone is no computer of its own, and its rows are the roster. */
function newTaskHasFolder(picked: Place | undefined, fallback: FolderPlace | undefined, reading: ReturnType<typeof useAgentCreationMounts>, devicesRead: boolean) {
  return agentHasFolder({
    picked: picked ? !isPhone(picked) && Boolean(picked.folder.path) : undefined, defaultPlace: fallback,
    mounts: reading.state === 'unknown' ? undefined : valueOf(reading) ?? [], thisComputer: null, rosterRead: devicesRead,
  })
}

/**
 * Where a new task starts, in a group or not — the desktop's rule (agent-creation-block, owner 12-06: one component): the
 * folder decides the computer. The folders offered are `agentFolderPlaces`'; one whose computer does not take work now
 * reads dimmed and cannot be picked, and the default is the first that can (`defaultFolder`), ❌ an offline one. Outside a
 * group this phone is one more row (no folder; the desktop has no such row). `missing` names the line shown when there is
 * nothing to start in.
 */
export function useNewTaskPlace(chatId: string | null, rows: readonly CreateMachine[], devicesRead: boolean) {
  const { label: machineLabel } = useMachineLabel()
  const { memory } = useGroupFolderMemory(chatId ?? NEW_SESSION_DRAFT_KEY, !!chatId)
  const remembered = memory.state === 'value' && !memory.error ? memory.value : undefined
  const reading = useAgentCreationMounts(chatId)
  const mounts = valueOf(reading) ?? []
  const rowOf = (deviceId: string) => rows.find((row) => row.device.device_id === deviceId)
  const places = chatId ? mounts : agentFolderPlaces(mounts, {
    remembered,
    owned: (id) => { const row = rowOf(id); return !!row && !isPhoneDevice(row.device) }, first: null,
  })
  const available = (place: FolderPlace) => rowOf(place.deviceId)?.available === true
  const phones = chatId ? [] : rows.filter((row) => isPhoneDevice(row.device))
  const usable = (place: Place) => isPhone(place) ? place.phone.available : available(place.folder)
  const [chosenKey, setChosenKey] = useState<string | null>(null)
  const [picker, setPicker] = useState<{ submit: boolean } | null>(null)
  const [browsed, setBrowsed] = useState<FolderPlace | null>(null)
  const pending = useRef<string | null>(null)
  const folders = browsed && !places.some(folder => sameFolder(folder, browsed)) ? [...places, browsed] : places

  const offered = usableFirst<Place>(folders.map((folder) => ({ folder })), usable, phones.map((phone) => ({ phone })))
  const picked = offered.find((place) => placeKey(place) === chosenKey && usable(place))
  const fallback = defaultFolder(places, remembered, available)
  const chosen = chosenPlace(offered, picked, usable, fallback)
  const { machine, cwd, placeReady } = startLocation(chosen, rowOf)
  const collisionParent = chosen && !isPhone(chosen) ? folderCollisionParent(chosen.folder, offered) : undefined
  const onlineComputers = rows.filter(row => row.device.is_online && row.available && !isPhoneDevice(row.device))
  const known = !rows.some(row => row.available) || reading.state !== 'unknown' && memory.state !== 'unknown'
  const pick = (key: string) => {
    pending.current = picker?.submit ? key : null
    setChosenKey(key)
    setPicker(null)
  }
  return {
    machine,
    onlineComputer: onlineComputers[0],
    cwd,
    hasFolder: newTaskHasFolder(picked, fallback, reading, devicesRead),
    where: chosen && placeWords(chosen, machine, machineLabel, collisionParent),
    collisionParent,
    placeReady,
    pickerOpen: !!picker,
    control: { open: !!picker, disabled: !offered.length && !onlineComputers.length, onFolder: () => {
      pending.current = null
      setPicker({ submit: false })
    } },
    askFolder: () => setPicker(current => current ?? { submit: true }),
    consumePickedForSend: () => {
      if (!chosen || pending.current !== placeKey(chosen)) return false
      pending.current = null
      return true
    },
    overlay: picker ? <PhoneTaskPlaceMenu offered={offered} chosen={chosen} usable={usable} rowOf={rowOf}
      computers={rows.filter(row => !isPhoneDevice(row.device))} last={remembered} onPick={pick} onClose={() => setPicker(null)}
      onBrowse={async folder => {
        if (chatId && !places.some(place => sameFolder(place, folder))) await mountFolder({ chatId, ...folder })
        setBrowsed(folder)
        pick(placeKey({ folder }))
      }} /> : null,
    /** An unconfirmed device/mount read is not proof of an offline computer. */
    unavailable: known && !chosen && !onlineComputers.length,
    /** The folder this Agent started in is the next one's default, on the desktop's New Agent page too (not in a group). */
    remember: (ownerId: string | null) => {
      if (chatId || !cwd || !machine || !ownerId) return
      void rememberGroupFolder(ownerId, NEW_SESSION_DRAFT_KEY, { deviceId: machine.device.device_id, path: cwd }).catch((error: unknown) => {
        rendererLogger('phone-create').warn({ error }, 'could not remember the folder')
      })
    },
  }
}

/** The place's words: its computer (or the phone), and its folder (「notes · parent」 when names collide), when it has one. */
function placeWords(place: Place, machine: CreateMachine | undefined, machineLabel: (device: CreateMachine['device']) => string, parent?: string) {
  if (isPhone(place)) return { device: machineLabel(place.phone.device), folder: null }
  return { device: machine ? machineLabel(machine.device) : place.folder.deviceId, folder: `${folderName(place.folder.path)}${parent ? ` · ${parent}` : ''}` }
}
