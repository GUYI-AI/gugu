import { useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { RemoteFolderPicker } from '@/components/RemoteFolderPicker'
import { messageForUser } from '@/lib/userFacingError'
import { ListRow } from '@/components/ui/ListRow'
import { Check, ChevronRight, Folder, Monitor, Smartphone } from '@/lib/icons'
import { basenameFromAnyPath, shortHome } from '@shared/path-name'
import type { CreateMachine } from '../../components/session-watch/create-target'
import { useMachineLabel } from '../../components/session-watch/useMachineLabel'
import { PhoneComposerSheet } from '../composer/PhoneComposerControls'
import { isPhone, placeKey, type FolderPlace, type Place } from './phone-task-place'

/**
 * The new task's folder menu: every place offered, as the desktop's rows — the folder's name, then 「computer: path」 under
 * it (design review 12-06). One that cannot be used now reads dimmed and cannot be picked.
 */
export function PhoneTaskPlaceMenu({ offered, chosen, usable, rowOf, onPick, onClose, anchor, computers, onBrowse }: {
  offered: readonly Place[]; chosen: Place | null; usable: (place: Place) => boolean; rowOf: (deviceId: string) => CreateMachine | undefined
  computers: readonly CreateMachine[]; onBrowse: (folder: FolderPlace) => Promise<void>
  onPick: (key: string) => void; onClose: () => void; anchor: RefObject<HTMLButtonElement | null>
}) {
  const { t } = useTranslation('mobileCreateControls')
  const { t: tc } = useTranslation('common')
  const { label: machineLabel } = useMachineLabel()
  const [computer, setComputer] = useState<CreateMachine | null>(null)
  const [error, setError] = useState<string | null>(null)
  const picking = useRef(false)
  const back = () => { if (!picking.current) { setComputer(null); setError(null) } }
  const close = () => { if (!picking.current) onClose() }
  const select = async (deviceId: string, path: string) => {
    if (picking.current) return
    picking.current = true
    setError(null)
    try { await onBrowse({ deviceId, path }) }
    catch (error) { setError(messageForUser(error)) }
    finally { picking.current = false }
  }
  const folderRow = (folder: FolderPlace) => {
    const row = rowOf(folder.deviceId)
    return { title: basenameFromAnyPath(folder.path) || folder.path, subtitle: `${row ? machineLabel(row.device) : folder.deviceId}: ${shortHome(folder.path)}` }
  }
  return (
    <PhoneComposerSheet open anchor={anchor} title={computer ? machineLabel(computer.device) : t('folder')}
      testId="phone-task-folder-card" onClose={close} onBack={computer ? back : undefined}>
      {computer ? <>
        <RemoteFolderPicker deviceId={computer.device.device_id} onCancel={back} onSelect={path => { void select(computer.device.device_id, path) }} />
        {error && <p role="alert" className="gg-aw-action-error">{error}</p>}
      </> : <div className="flex flex-col py-1" role="radiogroup">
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
        {computers.map(row => <ListRow key={row.device.device_id} role="button" tabIndex={0} mobile
          data-testid="phone-task-browse-folder" title={t('browseFolderOn', { device: machineLabel(row.device) })}
          leading={<Monitor className="size-4" />} trailing={<ChevronRight className="size-4" />}
          onClick={() => setComputer(row)} onKeyDown={event => {
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setComputer(row) }
          }} />)}
      </div>}
    </PhoneComposerSheet>
  )
}
