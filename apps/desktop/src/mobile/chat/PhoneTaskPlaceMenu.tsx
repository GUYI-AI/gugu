import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { ListRow } from '@/components/ui/ListRow'
import { Check, Folder, Smartphone } from '@/lib/icons'
import { basenameFromAnyPath, shortHome } from '@shared/path-name'
import type { CreateMachine } from '../../components/session-watch/create-target'
import { useMachineLabel } from '../../components/session-watch/useMachineLabel'
import { PhoneComposerSheet } from '../composer/PhoneComposerControls'
import { isPhone, placeKey, type FolderPlace, type Place } from './phone-task-place'

/**
 * The new task's folder menu: every place offered, as the desktop's rows — the folder's name, then 「computer: path」 under
 * it (design review 12-06). One that cannot be used now reads dimmed and cannot be picked.
 */
export function PhoneTaskPlaceMenu({ offered, chosen, usable, rowOf, onPick, onClose, anchor }: {
  offered: readonly Place[]; chosen: Place | null; usable: (place: Place) => boolean; rowOf: (deviceId: string) => CreateMachine | undefined
  onPick: (key: string) => void; onClose: () => void; anchor: RefObject<HTMLButtonElement | null>
}) {
  const { t } = useTranslation('mobileCreateControls')
  const { t: tc } = useTranslation('common')
  const { label: machineLabel } = useMachineLabel()
  const folderRow = (folder: FolderPlace) => {
    const row = rowOf(folder.deviceId)
    return { title: basenameFromAnyPath(folder.path) || folder.path, subtitle: `${row ? machineLabel(row.device) : folder.deviceId}: ${shortHome(folder.path)}` }
  }
  return (
    <PhoneComposerSheet open anchor={anchor} title={t('folder')} testId="phone-task-folder-card" onClose={onClose}>
      <div className="flex flex-col py-1" role="radiogroup">
        {offered.map((place) => {
          const key = placeKey(place)
          const text = isPhone(place) ? { title: machineLabel(place.phone.device), subtitle: undefined } : folderRow(place.folder)
          const selected = !!chosen && placeKey(chosen) === key
          const off = !usable(place)
          const device = isPhone(place) ? place.phone.device : rowOf(place.folder.deviceId)?.device
          const status = off ? tc(device?.is_online === false ? 'connection.deviceOffline' : 'connection.unreachable') : null
          return (
            <ListRow key={key} mobile role="radio" aria-checked={selected} aria-disabled={off || undefined} data-option-id={key}
              data-testid={isPhone(place) ? 'phone-task-folder-phone' : 'phone-task-folder'} title={text.title} subtitle={text.subtitle}
              selected={selected} leading={isPhone(place) ? <Smartphone className="size-4" /> : <Folder className="size-4" />}
              trailing={status ? <span className="text-xs text-foreground-muted">{status}</span> : selected ? <Check className="size-4" /> : null} onClick={off ? undefined : () => onPick(key)} />
          )
        })}
      </div>
    </PhoneComposerSheet>
  )
}
