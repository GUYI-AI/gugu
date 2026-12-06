import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Folder, Smartphone } from '@/lib/icons'
import { basenameFromAnyPath, shortHome } from '@shared/path-name'
import type { CreateMachine } from '../../components/session-watch/create-target'
import { useMachineLabel } from '../../components/session-watch/useMachineLabel'
import { PhoneComposerSheet } from '../composer/PhoneComposerControls'
import { PhoneComposerChoice as Choice } from '../composer/PhoneComposerChoice'
import { isPhone, placeKey, type FolderPlace, type Place } from './phone-task-place'

/** The new task's folder menu: every place offered; one that cannot be used now reads dimmed. */
export function PhoneTaskPlaceMenu({ offered, chosen, usable, rowOf, onPick, onClose, anchor }: {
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
