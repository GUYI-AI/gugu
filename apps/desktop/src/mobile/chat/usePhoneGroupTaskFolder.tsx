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

/**
 * Where a new task starts, in a group or not — the desktop's rule (agent-creation-block, owner 12-06: one component): the
 * folder decides the computer. The folders offered are `agentFolderPlaces`'; one whose computer does not take work now
 * reads dimmed and cannot be picked, and the default is the first that can (`defaultFolder`), ❌ an offline one. Outside a
 * group this phone is one more row (no folder; the desktop has no such row). `missing` names the line shown when there is
 * nothing to start in.
 */
export function useNewTaskPlace(chatId: string | null, rows: readonly CreateMachine[]) {
  const { t } = useTranslation('mobileCreateControls')
  const { label: machineLabel } = useMachineLabel()
  const memoryKey = chatId ?? NEW_SESSION_DRAFT_KEY
  const { memory } = useGroupFolderMemory(memoryKey, !!chatId)
  const remembered = memory.state === 'value' && !memory.error ? memory.value : undefined
  const reading = useReplica(myMounts, [])
  const groupReading = useGroupMounts(chatId)
  const all = valueOf(reading) ?? []
  const rowOf = (deviceId: string) => rows.find((row) => row.device.device_id === deviceId)
  const places = agentFolderPlaces({
    groupMounts: chatId ? valueOf(groupReading) ?? [] : null, remembered, mounts: all,
    owned: (id) => { const row = rowOf(id); return !!row && !isPhoneDevice(row.device) }, first: null,
  })
  const available = (place: FolderPlace) => rowOf(place.deviceId)?.available === true
  const phones = chatId ? [] : rows.filter((row) => isPhoneDevice(row.device))
  const offered: Place[] = [...places.map((folder) => ({ folder })), ...phones.map((phone) => ({ phone }))]
  const usable = (place: Place) => 'phone' in place ? place.phone.available : available(place.folder)
  const [chosenKey, setChosenKey] = useState<string | null>(null)
  const [anchor, setAnchor] = useState<RefObject<HTMLButtonElement | null> | null>(null)
  const fallback = defaultFolder(places, remembered, available)
  const chosen = offered.find((place) => placeKey(place) === chosenKey && usable(place))
    ?? (fallback ? { folder: fallback } : phones.find((phone) => phone.available) ? { phone: phones.find((phone) => phone.available)! } : null)
  const machine = !chosen ? undefined : 'phone' in chosen ? chosen.phone : rowOf(chosen.folder.deviceId)
  const cwd = chosen && 'folder' in chosen ? chosen.folder.path : undefined
  const known = (chatId ? groupReading.state : reading.state) !== 'unknown' && memory.state !== 'unknown'
  const label = !chosen ? null : 'phone' in chosen ? machineLabel(chosen.phone.device)
    : `${machine ? machineLabel(machine.device) : chosen.folder.deviceId} · ${basenameFromAnyPath(chosen.folder.path) || chosen.folder.path}`
  const open = !!anchor
  const overlay = open ? (
    <PhoneComposerSheet open anchor={anchor ?? undefined} title={t('folder')} testId="phone-task-folder-card" onClose={() => setAnchor(null)}>
      <div className="flex flex-col py-1" role="radiogroup">
        {offered.map((place) => {
          const selected = !!chosen && placeKey(chosen) === placeKey(place)
          const row = 'phone' in place ? place.phone : rowOf(place.folder.deviceId)
          return (
            <Choice key={placeKey(place)} id={placeKey(place)} dimension="folder" testId={'phone' in place ? 'phone-task-folder-phone' : 'phone-task-folder'}
              name={'phone' in place ? machineLabel(place.phone.device) : basenameFromAnyPath(place.folder.path) || place.folder.path}
              description={'phone' in place ? null : `${row ? machineLabel(row.device) : place.folder.deviceId}: ${shortHome(place.folder.path)}`}
              icon={'phone' in place ? <Smartphone /> : <Folder />}
              selected={selected} disabled={!usable(place)} onClick={() => { setChosenKey(placeKey(place)); setAnchor(null) }} />
          )
        })}
      </div>
    </PhoneComposerSheet>
  ) : null
  return {
    machine,
    cwd,
    label,
    control: { open, onFolder: setAnchor },
    overlay,
    /** Nothing to start in: the group has no folder; outside one, no folder anywhere; or none of them can be used now. */
    missing: !known || chosen ? null
      : !offered.length ? chatId ? 'groupNoFolder' as const : 'homeNoFolder' as const
      : 'noMachine' as const,
    usable: !!machine && machine.available,
    /** The folder this Agent started in is the next one's default, on the desktop's New Agent page too (not in a group). */
    remember: (ownerId: string | null) => {
      if (chatId || !cwd || !machine || !ownerId) return
      void rememberGroupFolder(ownerId, NEW_SESSION_DRAFT_KEY, { deviceId: machine.device.device_id, path: cwd }).catch((error: unknown) => {
        rendererLogger('phone-create').warn({ error }, 'could not remember the folder')
      })
    },
  }
}
