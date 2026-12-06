import { useState, type RefObject } from 'react'
import { isPhoneDevice } from '@gugu/core/cloud/devices'
import { useReplica, valueOf } from '@/lib/replica'
import { myMounts, useGroupMounts } from '@/lib/groups/groupMounts'
import { basenameFromAnyPath } from '@shared/path-name'
import { NEW_SESSION_DRAFT_KEY } from '@renderer/features/sessions/composer-drafts'
import { agentFolderPlaces, defaultFolder, usableFirst } from '@renderer/features/sessions/agent-folder-default'
import { rememberGroupFolder, useGroupFolderMemory } from '@renderer/features/sessions/group-agent-folder'
import { rendererLogger } from '@/lib/log'
import type { CreateMachine } from '../../components/session-watch/create-target'
import { useMachineLabel } from '../../components/session-watch/useMachineLabel'
import { PhoneTaskPlaceMenu } from './PhoneTaskPlaceMenu'
import { isPhone, placeKey, type FolderPlace, type Place } from './phone-task-place'

/** The place chosen: the one picked while it can still be used, else the default folder, else a phone that can work. */
function chosenPlace(offered: readonly Place[], chosenKey: string | null, usable: (place: Place) => boolean, fallback: FolderPlace | null | undefined): Place | null {
  const picked = offered.find((place) => placeKey(place) === chosenKey && usable(place))
  if (picked) return picked
  if (fallback) return { folder: fallback }
  const phone = offered.find((place) => isPhone(place) && usable(place))
  return phone ?? null
}

/**
 * Where a new task starts, in a group or not — the desktop's rule (agent-creation-block, owner 12-06: one component): the
 * folder decides the computer. The folders offered are `agentFolderPlaces`'; one whose computer does not take work now
 * reads dimmed and cannot be picked, and the default is the first that can (`defaultFolder`), ❌ an offline one. Outside a
 * group this phone is one more row (no folder; the desktop has no such row). `missing` names the line shown when there is
 * nothing to start in.
 */
export function useNewTaskPlace(chatId: string | null, rows: readonly CreateMachine[]) {
  const { label: machineLabel } = useMachineLabel()
  const { memory } = useGroupFolderMemory(chatId ?? NEW_SESSION_DRAFT_KEY, !!chatId)
  const remembered = memory.state === 'value' && !memory.error ? memory.value : undefined
  const reading = useReplica(myMounts, [])
  const groupReading = useGroupMounts(chatId)
  const rowOf = (deviceId: string) => rows.find((row) => row.device.device_id === deviceId)
  const places = agentFolderPlaces({
    groupMounts: chatId ? valueOf(groupReading) ?? [] : null, remembered, mounts: valueOf(reading) ?? [],
    owned: (id) => { const row = rowOf(id); return !!row && !isPhoneDevice(row.device) }, first: null,
  })
  const available = (place: FolderPlace) => rowOf(place.deviceId)?.available === true
  const phones = chatId ? [] : rows.filter((row) => isPhoneDevice(row.device))
  const usable = (place: Place) => isPhone(place) ? place.phone.available : available(place.folder)
  const offered = usableFirst<Place>(places.map((folder) => ({ folder })), usable, phones.map((phone) => ({ phone })))
  const [chosenKey, setChosenKey] = useState<string | null>(null)
  const [anchor, setAnchor] = useState<RefObject<HTMLButtonElement | null> | null>(null)
  const chosen = chosenPlace(offered, chosenKey, usable, defaultFolder(places, remembered, available))
  const machine = !chosen ? undefined : isPhone(chosen) ? chosen.phone : rowOf(chosen.folder.deviceId)
  const cwd = chosen && !isPhone(chosen) ? chosen.folder.path : undefined
  const known = (chatId ? groupReading.state : reading.state) !== 'unknown' && memory.state !== 'unknown'
  const label = chosen && placeLabel(chosen, machine, machineLabel)
  return {
    machine,
    cwd,
    label,
    control: { open: !!anchor, onFolder: setAnchor },
    overlay: anchor ? <PhoneTaskPlaceMenu offered={offered} chosen={chosen} usable={usable} rowOf={rowOf} anchor={anchor}
      onPick={(key) => { setChosenKey(key); setAnchor(null) }} onClose={() => setAnchor(null)} /> : null,
    /** Nothing to start in: the group has no folder; outside one, no folder anywhere; or none of them can be used now. */
    missing: missingPlace(known && !chosen, offered.length > 0, !!chatId),
    /** The folder this Agent started in is the next one's default, on the desktop's New Agent page too (not in a group). */
    remember: (ownerId: string | null) => {
      if (chatId || !cwd || !machine || !ownerId) return
      void rememberGroupFolder(ownerId, NEW_SESSION_DRAFT_KEY, { deviceId: machine.device.device_id, path: cwd }).catch((error: unknown) => {
        rendererLogger('phone-create').warn({ error }, 'could not remember the folder')
      })
    },
  }
}

function missingPlace(missing: boolean, offered: boolean, inGroup: boolean) {
  if (!missing) return null
  if (offered) return 'noMachine' as const
  return inGroup ? 'groupNoFolder' as const : 'homeNoFolder' as const
}

/** The folder control's words: 「Computer · folder」, or the phone's name. */
function placeLabel(place: Place, machine: CreateMachine | undefined, machineLabel: (device: CreateMachine['device']) => string) {
  if (isPhone(place)) return machineLabel(place.phone.device)
  return `${machine ? machineLabel(machine.device) : place.folder.deviceId} · ${basenameFromAnyPath(place.folder.path) || place.folder.path}`
}
