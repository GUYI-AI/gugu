import { useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { menuShowsSearch } from '@gugu/session-ui/react/primitives'
import { openCloudComputerOnPhone, useCloudComputerEntry } from '@/components/cloudComputer/entry'
import { RemoteFolderPicker } from '@/components/RemoteFolderPicker'
import { Button } from '@/components/ui/Button'
import { Chip } from '@/components/ui/Chip'
import { messageForUser } from '@/lib/userFacingError'
import { CloudWakeSteps } from '@/components/cloudComputer/WakeSteps'
import { ConnectionStatus } from '@/components/connection/ConnectionStatus'
import { connectionStateOf } from '@/components/connection/connectionState'
import { CloudWakeAction } from '@/components/session-watch/CloudWakeAction'
import { useCloudComputerWake } from '@/hooks/useWakeCloudComputer'
import { wakeCreditPrompt } from '@/lib/billing/creditExhaustion'
import { cloudComputerNeedsWake, cloudComputerRetryHelps, deviceAcceptsWork } from '@gugu/core/cloud/cloudComputer'
import { Check, ChevronRight, Cloud, Folder, Monitor, Search, Smartphone } from '@/lib/icons'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import type { CreateMachine } from '../../components/session-watch/create-target'
import { useMachineLabel } from '../../components/session-watch/useMachineLabel'
import { NameEnds } from '../composer/NameEnds'
import { PhoneComposerSheet } from '../composer/PhoneComposerControls'
import { folderCollisionParent, folderName, isPhone, placeKey, type FolderPlace, type Place } from './phone-task-place'

/** A sleeping cloud computer: browsing it wakes it first, as on the desktop. */
const sleeps = (device: CreateMachine['device']) => cloudComputerNeedsWake(device.cloud_computer ?? null)
const canBrowse = (row: CreateMachine) => deviceAcceptsWork(row.device)
/** Its folders can be listed without waking anything: what the menu opens on by itself. */
const awake = (row: CreateMachine) => row.device.is_online && !sleeps(row.device)
/**
 * The new task's folder menu, the desktop's (ComposerFolderPicker) in the phone's sheet: folders first, with each computer named on the same row, and one fixed row for a folder not listed. That row, or a list with nothing in it, goes straight to
 * the folders of the computer used last; the computer is one line over them, and the computers are behind that line.
 */
export function PhoneTaskPlaceMenu({ offered, chosen, usable, rowOf, onPick, onClose, computers, last, onBrowse, onRemove }: {
  offered: readonly Place[]; chosen: Place | null; usable: (place: Place) => boolean; rowOf: (deviceId: string) => CreateMachine | undefined
  computers: readonly CreateMachine[]; last: { deviceId: string; path?: string } | null | undefined; onBrowse: (folder: FolderPlace) => Promise<void>
  onRemove?: (folder: FolderPlace, computer: string) => void
  onPick: (key: string) => void; onClose: () => void
}) {
  const { t } = useTranslation('mobileCreateControls')
  const { t: tc } = useTranslation('common')
  const { label: machineLabel } = useMachineLabel()
  const first = computers.find(awake) ?? computers.find(canBrowse)
  const usedLast = computers.find(row => awake(row) && row.device.device_id === last?.deviceId)
  const chosenOn = chosen && !isPhone(chosen) ? computers.find(row => awake(row) && row.device.device_id === chosen.folder.deviceId) : undefined
  const [step, setStep] = useState<'folders' | 'computers' | 'browse'>(offered.length || !first ? 'folders' : 'browse')
  const [computerId, setComputerId] = useState((chosenOn ?? usedLast ?? first)?.device.device_id)
  const computer = computers.find(row => row.device.device_id === computerId)
  const wake = useBrowsedCloudWake(computer, step === 'browse')
  const [search, setSearch] = useState('')
  const [error, setError] = useState<string | null>(null)
  const picking = useRef(false)
  const go = (next: typeof step) => { if (!picking.current) { setStep(next); setSearch(''); setError(null) } }
  const close = () => { if (!picking.current) onClose() }
  const select = async (deviceId: string, path: string) => {
    if (picking.current) return
    picking.current = true
    setError(null)
    try { await onBrowse({ deviceId, path }) }
    catch (error) { setError(messageForUser(error)) }
    finally { picking.current = false }
  }
  const deviceName = (deviceId: string) => { const row = rowOf(deviceId); return row ? machineLabel(row.device) : deviceId }
  /** Why a row that is off cannot be used. */
  const why = (device?: CreateMachine['device']) => tc(device?.is_online === false ? 'connection.deviceOffline' : 'connection.unreachable')

  const folderRow = (place: Place) => {
    const key = placeKey(place)
    const selected = !!chosen && placeKey(chosen) === key
    const props = { id: key, selected, off: !usable(place), onClick: () => onPick(key) }
    if (isPhone(place)) return <PlaceRow key={key} {...props} testId="phone-task-folder-phone" icon={<Smartphone />} name={place.phone.name} why={why(place.phone.machine?.device)}
      tag={place.phone.mine ? t('retiringSoon') : undefined} />
    const { deviceId, path } = place.folder
    const row = <PlaceRow key={key} {...props} testId="phone-task-folder" icon={<Folder />} name={folderName(path)}
      detail={deviceName(deviceId)} where={folderCollisionParent(place.folder, offered)} why={why(rowOf(deviceId)?.device)} />
    if (!props.off || !onRemove) return row
    return <div className="flex items-center" key={key}>
      <div className="min-w-0 flex-1">{row}</div>
      <Button variant="ghost" data-testid="remove-group-folder" onClick={() => onRemove(place.folder, deviceName(deviceId))}>
        {translateSessionMessage('groupAgent.removeFolder')}
        <span className="sr-only"> {deviceName(deviceId)} · {path}</span>
      </Button>
    </div>
  }

  const cloudRows = useCloudRows(close)
  const more = first && <Button variant="ghost" className="gg-phone-composer-choice" data-testid="phone-task-other-folder" onClick={() => go('browse')}>
    <Folder aria-hidden="true" /><span className="min-w-0 flex-1 text-[var(--fg)]">{translateSessionMessage('groupAgent.otherFolder')}</span><ChevronRight />
  </Button>

  const sheet = { open: true, taskPicker: true, testId: 'phone-task-folder-card', onClose: close } as const
  if (step === 'browse' && computer) {
    const deviceId = computer.device.device_id
    return <PhoneComposerSheet {...sheet} title={translateSessionMessage('groupAgent.chooseFolder')} className="gg-phone-place-sheet gg-phone-place-browse" onBack={offered.length ? () => go('folders') : undefined}>
      {computers.length + cloudRows.length > 1 && <PlaceRow id={deviceId} testId="phone-task-computer" icon={<Monitor />} name={machineLabel(computer.device)} drill off={false} onClick={() => go('computers')} />}
      <BrowsedFolders computer={computer} name={machineLabel(computer.device)} wake={wake}
        initialPath={!offered.length && computer === usedLast ? last?.path : undefined} onSelect={path => { void select(deviceId, path) }} />
      {error && <p role="alert" className="gg-aw-action-error">{error}</p>}
    </PhoneComposerSheet>
  }
  if (step === 'folders') return <PhoneComposerSheet {...sheet} {...searchedList({ title: translateSessionMessage('groupAgent.chooseFolder'), hint: t('searchFolders'), none: translateSessionMessage('groupAgent.noFoldersMatch'), search, setSearch,
    // With no computer to list, this is the only list of places there is, so the cloud computer closes it.
    rows: [...offered.map(place => ({ words: isPhone(place) ? place.phone.name : `${place.folder.path} ${deviceName(place.folder.deviceId)}`, row: folderRow(place) })),
      ...(first ? [] : cloudRows)],
    more })} />
  return <PhoneComposerSheet {...sheet} onBack={() => go('browse')} {...searchedList({ title: t('chooseComputer'), hint: t('searchComputers'), none: t('noComputersMatch'), search, setSearch,
    rows: [...[...computers].sort((a, b) => Number(canBrowse(b)) - Number(canBrowse(a))).map(row => ({ words: machineLabel(row.device), row: <PlaceRow key={row.device.device_id} id={row.device.device_id}
      testId="phone-task-browse-folder" icon={<Monitor />} name={machineLabel(row.device)} off={!canBrowse(row)} why={why(row.device)} selected={row === computer}
      onClick={() => { setComputerId(row.device.device_id); go('browse') }} /> })), ...cloudRows] })} />
}

/** The wake of the cloud computer being browsed. It belongs to the open menu: once per opening, however often the folders
 *  are swapped for the waiting and back. A refused wake clears the device's cloud state, so which computer is the cloud one
 *  is remembered. */
function useBrowsedCloudWake(computer: CreateMachine | undefined, browsing: boolean) {
  const [cloudId, setCloudId] = useState<string>()
  const device = computer?.device
  if (device?.cloud_computer && device.device_id !== cloudId) setCloudId(device.device_id)
  return useCloudComputerWake(browsing && device && device.device_id === cloudId ? device : null)
}

/** The folders of the computer being browsed, or why they cannot be listed yet. A computer gone offline while its folders
 *  are open is said so, with when it was last seen; back online, they are listed again. */
function BrowsedFolders({ computer: { device }, name, wake, initialPath, onSelect }: {
  computer: CreateMachine; name: string; wake: ReturnType<typeof useCloudComputerWake>
  initialPath?: string; onSelect: (path: string) => void
}) {
  if (wake.issue || sleeps(device)) return <WakingFolders device={device} name={name} wake={wake} />
  if (device.is_online) return <RemoteFolderPicker compact deviceId={device.device_id} initialPath={initialPath} onSelect={onSelect} />
  return <div className="gg-phone-composer-sheet-status" data-testid="phone-task-folder-offline">
    <ConnectionStatus state="device_offline" subject={name} lastSeenAt={device.last_seen_at} />
  </div>
}

/** Where a sleeping cloud computer's folders will be: it is woken, and they are listed once it is back. */
function WakingFolders({ device, name, wake: { issue, dropped, retry } }: {
  device: CreateMachine['device']; name: string; wake: ReturnType<typeof useCloudComputerWake>
}) {
  const { t } = useTranslation('common')
  const stopped = !!issue || dropped
  const credit = wakeCreditPrompt(issue?.kind, false)
  return <div className="gg-phone-composer-sheet-status" data-testid="phone-task-folder-waking">
    <ConnectionStatus state={connectionStateOf({ answering: false, deviceOnline: false, cloudWaking: true, cloudWakeFailed: !!issue })}
      word={issue ? t('connection.unreachable') : undefined} subject={name} lastSeenAt={device.last_seen_at}
      detail={credit?.text ?? (issue ? t(`cloudComputer.reason.${issue.kind}`) : null)} />
    <CloudWakeAction credit={credit} final={!!issue && !cloudComputerRetryHelps(issue.kind)} retry={stopped ? retry : undefined} />
    {!stopped && <CloudWakeSteps deviceId={device.device_id} />}
  </div>
}

/** The cloud computer among the places, when there is none to use yet: dimmed, and it opens its own page. */
function useCloudRows(close: () => void): { words: string; row: ReactNode }[] {
  const cloud = useCloudComputerEntry()
  if (!cloud) return []
  return [{ words: cloud.label, row: <PlaceRow key="cloud" id="cloud" testId="phone-task-cloud-computer"
    icon={<Cloud className="text-[var(--muted-fg)]" />} name={cloud.label} detail={cloud.hint} dim drill off={false}
    onClick={() => { close(); openCloudComputerOnPhone() }} /> }]
}

/** What the sheet shows for a list of places: its rows, and under them the search a long list gets and one more row. */
function searchedList({ title, hint, none, rows, more, search, setSearch }: {
  title: string; hint: string; none: string; rows: { words: string; row: ReactNode }[]; more?: ReactNode; search: string; setSearch: (search: string) => void
}) {
  const query = search.trim().toLowerCase()
  const shown = rows.filter(({ words }) => words.toLowerCase().includes(query))
  const searchable = menuShowsSearch(rows.length)
  return {
    title, className: 'gg-phone-place-sheet',
    footer: searchable || more ? <>
      {searchable && <label className="gg-phone-composer-search"><Search /><input type="search" value={search} aria-label={hint} placeholder={hint} onChange={event => setSearch(event.target.value)} /></label>}
      {more}
    </> : undefined,
    children: <div role="radiogroup" aria-label={title}>
      {shown.map(({ row }) => row)}
      {!shown.length && <p role="status" className="gg-phone-composer-sheet-status">{none}</p>}
    </div>,
  }
}

function PlaceRow({ id, testId, icon, name, detail, where, selected, off, why, drill, dim, tag, onClick }: {
  id: string; testId: string; icon: ReactNode; name: string; detail?: string; where?: string
  selected?: boolean; off: boolean; why?: string; drill?: boolean; dim?: boolean; tag?: string; onClick: () => void
}) {
  return <Button variant="ghost" className="gg-phone-composer-choice" data-testid={testId} data-option-id={id}
    {...(drill ? {} : { role: 'radio', 'aria-checked': !!selected })} data-selected={selected || undefined} disabled={off} onClick={onClick}>
    {icon}
    <span className="gg-phone-place-words">
      <span className="flex min-w-0" data-dim={dim || undefined}><NameEnds>{name}</NameEnds></span>
      {(detail || off) && <span className="gg-phone-place-detail">
        {detail && <NameEnds>{detail}</NameEnds>}
        {where && <span className="gg-phone-place-parent"> · {where}</span>}
        {off && <span className="gg-phone-place-status">{detail && ' · '}{why}</span>}
      </span>}
    </span>
    {tag && <Chip appearance="filled">{tag}</Chip>}
    {drill ? <ChevronRight /> : !off && selected && <Check />}
  </Button>
}
