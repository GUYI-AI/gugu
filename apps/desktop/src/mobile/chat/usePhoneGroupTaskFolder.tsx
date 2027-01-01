import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { isPhoneDevice } from '@gugu/core/cloud/devices'
import { mountFolder } from '@/lib/groups/groupMounts'
import { composerDrafts, NEW_SESSION_DRAFT_KEY } from '@renderer/features/sessions/composer-drafts'
import { agentHasFolder, sameFolder, usableFirst } from '@renderer/features/sessions/agent-folder-default'
import { useAgentPlaces, useGroupFolderRemoval } from '@renderer/features/sessions/agent-place'
import { rememberGroupFolder } from '@renderer/features/sessions/group-agent-folder'
import { rendererLogger } from '@/lib/log'
import { usePhoneAgentSwitch } from '../local-agent/usePhoneAgentSwitch'
import type { CreateMachine } from '../../components/session-watch/create-target'
import { useMachineLabel } from '../../components/session-watch/useMachineLabel'
import { PhoneTaskPlaceMenu } from './PhoneTaskPlaceMenu'
import { folderCollisionParent, folderName, isPhone, phoneKey, placeKey, type FolderPlace, type Place } from './phone-task-place'

/**
 * The place chosen: the one picked while it can still be used, else (once read) the default folder, else a phone that
 * works already (❌ one to be turned on: that is the person's pick). Unread, or a read that failed: nothing but the one picked (❌ a guess said as the remembered place).
 */
function chosenPlace(offered: readonly Place[], picked: Place | undefined, usable: (place: Place) => boolean, defaultPlace: FolderPlace | undefined, unsettled: boolean): Place | null {
  if (picked) return picked
  if (unsettled) return null
  if (defaultPlace) return { folder: defaultPlace }
  const phone = offered.find((place) => isPhone(place) && place.phone.machine && usable(place))
  return phone ?? null
}

function startLocation(chosen: Place | null, rowOf: (deviceId: string) => CreateMachine | undefined) {
  if (!chosen) return { machine: undefined, cwd: undefined, placeReady: false }
  if (isPhone(chosen)) return { machine: chosen.phone.machine, cwd: undefined, placeReady: !!chosen.phone.machine }
  const { deviceId, path } = chosen.folder
  return { machine: rowOf(deviceId), cwd: path, placeReady: !!path }
}

/**
 * The desktop's decision (agentHasFolder): a phone is no computer of its own, and its rows are the roster. The mounts
 * count as unread while the place is (`useAgentPlaces().waiting`), as on the desktop.
 */
function newTaskHasFolder(picked: Place | undefined, defaultPlace: FolderPlace | undefined, mounts: readonly FolderPlace[] | undefined, devicesRead: boolean) {
  return agentHasFolder({
    picked: picked ? !isPhone(picked) && Boolean(picked.folder.path) : undefined, defaultPlace,
    mounts, thisComputer: null, rosterRead: devicesRead,
  })
}

/**
 * Where a new task starts, in a group or not: the desktop's place (`useAgentPlaces`, owner 12-06: one component) — the
 * folder decides the computer; one whose computer does not take work now reads dimmed and cannot be picked. Outside a group
 * this phone is one more row (no folder; the desktop has no such row), offered before it runs agents too: the send turns that
 * on, and goes once it is ready. A first-screen card's pick is in the draft (`draftKey`). Until the place is read nothing is chosen
 * (`waiting`): the trigger holds the unknown slot, ❌ a computer guessed and replaced a moment later. `unavailable` says there is
 * nothing to start in.
 */
export function useNewTaskPlace(chatId: string | null, rows: readonly CreateMachine[], devicesRead: boolean, draftKey: string | null) {
  const { t } = useTranslation('mobileWorkspace')
  const thisPhone = usePhoneAgentSwitch()
  const { label: machineLabel } = useMachineLabel()
  const rowOf = (deviceId: string) => rows.find((row) => row.device.device_id === deviceId)
  const { remembered, mounts, places, available, waiting, readFailed, retry, defaultPlace } = useAgentPlaces({
    chatId, memoryKey: chatId ?? NEW_SESSION_DRAFT_KEY, required: !!chatId,
    devices: {
      read: devicesRead, local: null,
      owned: (id) => { const row = rowOf(id); return !!row && !isPhoneDevice(row.device) },
      accepts: (id) => rowOf(id)?.available === true,
    },
  })
  const phones = phonePlaces(chatId ? [] : rows.filter((row) => isPhoneDevice(row.device)), chatId ? null : thisPhone.deviceId, machineLabel, t('thisPhone'))
  const usable = (place: Place) => isPhone(place) ? place.phone.machine?.available !== false : available(place.folder)
  const [chosenKey, setChosenKey] = useState(() => cardPick(draftKey))
  const [picker, setPicker] = useState<{ submit: boolean } | null>(null)
  const [browsed, setBrowsed] = useState<FolderPlace | null>(null)
  const removal = useGroupFolderRemoval(chatId, mounts, folder => {
    setBrowsed(before => sameFolder(before, folder) ? null : before)
    setChosenKey(before => before === placeKey({ folder }) ? null : before)
  })
  const pending = useRef<string | null>(null)
  // The phone was said to have failed: what waited for it goes with the next press, ❌ by itself if the phone comes up later.
  const { deviceId: myPhone, failed } = thisPhone
  useEffect(() => { if (failed && myPhone && pending.current === phoneKey(myPhone)) pending.current = null }, [failed, myPhone])
  const folders = browsed && !places.some(folder => sameFolder(folder, browsed)) ? [...places, browsed] : places

  const offered = usableFirst<Place>(folders.map((folder) => ({ folder })), usable, phones)
  const picked = offered.find((place) => placeKey(place) === chosenKey && usable(place))
  const chosen = chosenPlace(offered, picked, usable, defaultPlace, waiting || readFailed)
  const { machine, cwd, placeReady } = startLocation(chosen, rowOf)
  const phoneOff = isPhoneOff(chosen)
  const collisionParent = chosen && !isPhone(chosen) ? folderCollisionParent(chosen.folder, offered) : undefined
  // `available` is `deviceAcceptsWork` (create-target.ts). These rows never hold the hidden cloud home: the caller lists
  // `visibleMachines`, which leaves it out (a bought cloud computer is a machine like the others).
  const anyComputer = rows.some(row => row.available && !isPhoneDevice(row.device))
  const pick = (key: string) => {
    pending.current = null
    setChosenKey(key)
    thisPhone.reset()
    setPicker(null)
    if (draftKey) composerDrafts.forKey(draftKey).setFolderSelection(undefined)
    if (picker?.submit) void startOn(key, isPhoneOff(offered.find((place) => placeKey(place) === key)))
  }
  /** The send that asked goes once this place can take it (`consumePickedForSend`): a phone that is off is turned on first. */
  async function startOn(key: string, off: boolean) {
    pending.current = key
    if (off && !await thisPhone.turnOn()) pending.current = null
  }
  function placeOverlay() {
    const { dialog, request } = removal
    if (dialog || !picker) return dialog
    return <PhoneTaskPlaceMenu offered={offered} chosen={chosen} usable={usable} rowOf={rowOf}
      computers={rows.filter(row => !isPhoneDevice(row.device))} last={remembered} onPick={pick} onClose={() => setPicker(null)}
      onRemove={devicesRead && request ? (folder, computer) => {
        pending.current = null
        setPicker(null)
        request(folder, computer)
      } : undefined}
      onBrowse={async folder => {
        if (chatId && !places.some(place => sameFolder(place, folder))) await mountFolder({ chatId, ...folder })
        setBrowsed(folder)
        pick(placeKey({ folder }))
      }} />
  }
  return {
    machine,
    cwd,
    hasFolder: newTaskHasFolder(picked, defaultPlace, waiting ? undefined : mounts, devicesRead),
    where: chosen && placeWords(chosen, machine, machineLabel, collisionParent),
    /** Nothing chosen yet because the place is still being read. */
    waiting: !chosen && waiting,
    /** The remembered folder or the mounts could not be read (the desktop's `readFailed`): said, with `retry`. */
    readFailed: !chosen && readFailed,
    retry,
    collisionParent,
    placeReady,
    pickerOpen: !!picker,
    control: { open: !!picker, disabled: !offered.length && !anyComputer, onFolder: () => {
      pending.current = null
      setPicker({ submit: false })
    } },
    /** A send with nowhere to start yet: it asks for the place, or turns on the phone chosen; then it goes. */
    askFolder: () => {
      if (chosen && phoneOff) void startOn(placeKey(chosen), true)
      else setPicker(current => current ?? { submit: true })
    },
    /** This phone is chosen and does not run agents yet. */
    phoneOff,
    /** What the send is waiting for on that phone, or why it did not start. */
    phoneStart: phoneOff ? thisPhone.start : null,
    consumePickedForSend: () => {
      if (!chosen || pending.current !== placeKey(chosen)) return false
      pending.current = null
      return true
    },
    overlay: placeOverlay(),
    /** Read, and nothing to start in: no folder that can be used and no computer online. */
    unavailable: !waiting && !chosen && !anyComputer && !offered.some((place) => isPhone(place) && usable(place)),
    /** The folder this Agent started in is the next one's default, on the desktop's New Agent page too (not in a group). */
    remember: (ownerId: string | null) => {
      if (chatId || !cwd || !machine || !ownerId) return
      void rememberGroupFolder(ownerId, NEW_SESSION_DRAFT_KEY, { deviceId: machine.device.device_id, path: cwd }).catch((error: unknown) => {
        rendererLogger('phone-create').warn({ error }, 'could not remember the folder')
      })
    },
  }
}

const isPhoneOff = (place: Place | null | undefined) => !!place && isPhone(place) && !place.phone.machine

/** The phone a first-screen card picked for the draft it filled. */
function cardPick(draftKey: string | null) {
  const deviceId = draftKey && composerDrafts.forKey(draftKey).folderSelection?.deviceId
  return deviceId ? phoneKey(deviceId) : null
}

/** The phones to start on. Mine is one of them when it runs no agents now, too: without its machine, it is to be turned on. */
function phonePlaces(rows: readonly CreateMachine[], mine: string | null, label: (device: CreateMachine['device']) => string, thisPhone: string): Place[] {
  const running = rows.filter((row) => row.available || row.device.device_id !== mine)
    .map((machine) => ({ phone: { deviceId: machine.device.device_id, name: label(machine.device), mine: machine.device.device_id === mine, machine } }))
  const on = !mine || running.some(({ phone }) => phone.deviceId === mine)
  return on ? running : [{ phone: { deviceId: mine, name: thisPhone, mine: true } }, ...running]
}

/** The place's words: its computer (or the phone), and its folder (「notes · parent」 when names collide), when it has one. */
function placeWords(place: Place, machine: CreateMachine | undefined, machineLabel: (device: CreateMachine['device']) => string, parent?: string) {
  if (isPhone(place)) return { device: place.phone.name, folder: null }
  return { device: machine ? machineLabel(machine.device) : place.folder.deviceId, folder: `${folderName(place.folder.path)}${parent ? ` · ${parent}` : ''}` }
}
