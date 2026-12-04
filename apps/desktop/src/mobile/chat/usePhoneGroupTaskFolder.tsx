import { useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { deviceAcceptsWork } from '@gugu/core/cloud/cloudComputer'
import { ListRow } from '@/components/ui/ListRow'
import { Check, Folder } from '@/lib/icons'
import { valueOf } from '@/lib/replica'
import { useGroupMounts, type GroupMount } from '@/lib/groups/groupMounts'
import { useDevicesStore } from '@/store/devicesContext'
import { basenameFromAnyPath, shortHome } from '@shared/path-name'
import type { CreateMachine } from '../../components/session-watch/create-target'
import { useMachineLabel } from '../../components/session-watch/useMachineLabel'
import { PhoneComposerSheet } from '../composer/PhoneComposerControls'

const mountKey = (mount: GroupMount) => `${mount.deviceId}\u0000${mount.path}`

/**
 * The folder a task created in a group starts in: one of my folders mounted on this group (any of my devices), or none
 * (the form's own device choice, a task workspace there). A chosen folder decides the device and is sent as the
 * directory; the list is the same with any number of mounts, none included. Not in a group (`chatId` null) = null.
 */
export function usePhoneGroupTaskFolder(chatId: string | null) {
  const { t } = useTranslation('mobileCreateControls')
  const { t: tf } = useTranslation('mobileTaskFlow')
  const { devices } = useDevicesStore()
  const { label: machineLabel } = useMachineLabel()
  const mounts = valueOf(useGroupMounts(chatId)) ?? []
  const [chosenKey, setChosenKey] = useState<string | null>(null)
  const [anchor, setAnchor] = useState<RefObject<HTMLButtonElement | null> | null>(null)
  const chosen = mounts.find((mount) => mountKey(mount) === chosenKey) ?? null
  const device = chosen ? devices.find((row) => row.device_id === chosen.deviceId) : undefined
  const machine: CreateMachine | undefined = device && chosen
    ? { device, localProjectId: null, path: chosen.path, available: deviceAcceptsWork(device) }
    : undefined
  const open = !!anchor
  if (!chatId) return null
  const overlay = open ? (
    <PhoneComposerSheet open anchor={anchor ?? undefined} title={t('folder')} testId="phone-task-folder-card" onClose={() => setAnchor(null)}>
      <div className="flex flex-col py-1" role="radiogroup">
        <ListRow mobile data-testid="phone-task-folder-none" title={tf('noFolder')} selected={chosen === null}
          onClick={() => { setChosenKey(null); setAnchor(null) }} leading={<Folder className="size-4" />}
          trailing={chosen === null ? <Check className="size-4" /> : null} />
        {mounts.map((mount) => {
          const row = devices.find((one) => one.device_id === mount.deviceId)
          return (
            <ListRow key={mountKey(mount)} mobile data-testid="phone-task-folder" title={basenameFromAnyPath(mount.path) || mount.path}
              selected={chosenKey === mountKey(mount)} onClick={() => { setChosenKey(mountKey(mount)); setAnchor(null) }}
              leading={<Folder className="size-4" />}
              subtitle={`${row ? machineLabel(row) : mount.deviceId}: ${shortHome(mount.path)}`}
              trailing={chosenKey === mountKey(mount) ? <Check className="size-4" /> : null} />
          )
        })}
      </div>
    </PhoneComposerSheet>
  ) : null
  return { machine, control: { open, onFolder: setAnchor }, overlay }
}
