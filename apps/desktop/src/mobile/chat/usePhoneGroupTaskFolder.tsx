import { useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { isPhoneDevice } from '@gugu/core/cloud/devices'
import { Folder, Smartphone } from '@/lib/icons'
import { useReplica, valueOf } from '@/lib/replica'
import { myMounts, useGroupMounts } from '@/lib/groups/groupMounts'
import { basenameFromAnyPath, shortHome } from '@shared/path-name'
import { NEW_SESSION_DRAFT_KEY } from '@renderer/features/sessions/composer-drafts'
import { agentFolderPlaces, defaultFolder } from '@renderer/features/sessions/agent-folder-default'
import { rememberGroupFolder, useGroupFolderMemory } from '@renderer/features/sessions/group-agent-folder'
import { rendererLogger } from '@/lib/log'
import type { CreateMachine } from '../../components/session-watch/create-target'
import { useMachineLabel } from '../../components/session-watch/useMachineLabel'
import { PhoneComposerSheet } from '../composer/PhoneComposerControls'
import { PhoneComposerChoice as Choice } from '../composer/PhoneComposerChoice'

type FolderPlace = { deviceId: string; path: string }
/** What a new task starts in: a folder on one of my computers, or (outside a group) this phone, which has no folder. */
type Place = { folder: FolderPlace } | { phone: CreateMachine }

const placeKey = (place: Place) => 'phone' in place ? `phone\u0000${place.phone.device.device_id}` : `${place.folder.deviceId}\u0000${place.folder.path}`

const isPhone = (place: Place): place is { phone: CreateMachine } => 'phone' in place

/** The place chosen: the one picked while it can still be used, else the default folder, else a phone that can work. */
function chosenPlace(offered: readonly Place[], chosenKey: string | null, usable: (place: Place) => boolean, fallback: FolderPlace | null | undefined): Place | null {
  const picked = offered.find((place) => placeKey(place) === chosenKey && usable(place))
  if (picked) return picked
  if (fallback) return { folder: fallback }
  const phone = offered.find((place) => isPhone(place) && usable(place))
  return phone ?? null
}

function PlaceMenu({ offered, chosen, usable, rowOf, onPick, onClose, anchor }: {
  offered: readonly Place[]; chosen: Place | null; usable: (place: Place) => boolean; rowOf: (deviceId: string) => CreateMachine | undefined
  onPick: (key: string) => void; onClose: () => void; anchor: RefObject<HTMLButtonElement | null>
}) {
  const { t } = useTranslation('mobileCreateControls')
  const { label: machineLabel } = useMachineLabel()
  const folderRow = (folder: FolderPlace) => {
    const row = rowOf(folder.deviceId)
    return { name: basenameFromAnyPath(folder.path) || folder.path, description: `${row ? machineLabel(row.device) : folder.deviceId}: ${shortHome(folder.path)}` }
  }
  return (
    <PhoneComposerSheet open anchor={anchor} title={t('folder')} testId="phone-task-folder-card" onClose={onClose}>
      <div className="flex flex-col py-1" role="radiogroup">
        {offered.map((place) => {
          const key = placeKey(place)
          const text = isPhone(place) ? { name: machineLabel(place.phone.device), description: null } : folderRow(place.folder)
          return (
            <Choice key={key} id={key} dimension="folder" testId={isPhone(place) ? 'phone-task-folder-phone' : 'phone-task-folder'}
              name={text.name} description={text.description} icon={isPhone(place) ? <Smartphone /> : <Folder />}
              selected={!!chosen && placeKey(chosen) === key} disabled={!usable(place)} onClick={() => onPick(key)} />
          )
        })}
      </div>
    </PhoneComposerSheet>
  )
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
  const offered: Place[] = [...places.map((folder) => ({ folder })), ...phones.map((phone) => ({ phone }))]
  const usable = (place: Place) => isPhone(place) ? place.phone.available : available(place.folder)
  const [chosenKey, setChosenKey] = useState<string | null>(null)
  const [anchor, setAnchor] = useState<RefObject<HTMLButtonElement | null> | null>(null)
  const chosen = chosenPlace(offered, chosenKey, usable, defaultFolder(places, remembered, available))
  const machine = !chosen ? undefined : isPhone(chosen) ? chosen.phone : rowOf(chosen.folder.deviceId)
  const cwd = chosen && !isPhone(chosen) ? chosen.folder.path : undefined
  const known = (chatId ? groupReading.state : reading.state) !== 'unknown' && memory.state !== 'unknown'
  const label = !chosen ? null : isPhone(chosen) ? machineLabel(chosen.phone.device)
    : `${machine ? machineLabel(machine.device) : chosen.folder.deviceId} · ${basenameFromAnyPath(chosen.folder.path) || chosen.folder.path}`
  return {
    machine,
    cwd,
    label,
    control: { open: !!anchor, onFolder: setAnchor },
    overlay: anchor ? <PlaceMenu offered={offered} chosen={chosen} usable={usable} rowOf={rowOf} anchor={anchor}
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
