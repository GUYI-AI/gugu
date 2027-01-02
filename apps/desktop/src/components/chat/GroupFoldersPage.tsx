import { createPortal } from 'react-dom'
import { groupPanelError } from './groupPanelError'
import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useMobileShell } from '@/hooks/useMobileShell'
import { openPanelItem } from '@renderer/features/chats/chat-tabs/chat-layouts'
import { folderItem } from '@renderer/features/chats/chat-tabs/chat-panel-item'
import { folderWorkspace } from '@shared/extensions/app-runtime-protocol'
import { openPhoneFolder } from '@/mobile/chat/phone-sidebar-navigation'
import type { GroupAgentItem } from '@gugu/core/shared/types/chat'
import { cn } from '@/lib/cn'
import { Folder, Monitor, MoreHorizontal, Plus } from '@/lib/icons'
import { countGroupFolderAgents, folderName, folderPath, groupFolderMachines, groupFolders } from '@/lib/groups/groupFolderView'
import { mountFolder, unmountFolder, type GroupMount } from '@/lib/groups/groupMounts'
import { useReplica, valueOf, type Reading } from '@/lib/replica'
import { useReadContacts } from '@/hooks/useReadContacts'
import { useContactList } from '@/store/contactsContext'
import { devicesModel } from '@/store/devicesCache'
import { useDevicesStore } from '@/store/devicesContext'
import { useThisDeviceId } from '@/store/thisDevice'
import { rpc } from '@renderer/lib/ipc'
import { homeDirectory } from '@renderer/lib/machine-paths'
import { findRemoteHostsBridge, hostAcceptsWork, pickableWorkDevices, readRemoteHostDevices, subscribeRemoteHostDevices } from '@shared/remote-hosts'
import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import { DropdownMenu, MenuItem, MenuRowName, MenuSearch, MenuSeparator, menuRowStateClassName, searchableMenuClassName, useMenuSearch } from '../ui/Menu'
import { menuGroupLabel } from '@gugu/session-ui/styles/recipes/menu'
import { MachineConnectionNotice } from '../connection/MachineConnectionNotice'
import { Unknown } from '../ui/Unknown'

export function GroupFoldersPage({ chatId, mounts, agents, ownerId, readOnly, onError, openInSession, headerActions }: {
  headerActions?: HTMLDivElement | null
  chatId: string
  mounts: Reading<GroupMount[]>
  agents: readonly Pick<GroupAgentItem, 'id'>[]
  ownerId: string | null
  readOnly: boolean
  onError: (error: string | null) => void
  openInSession?: (viewState: Record<string, unknown>) => Promise<void>
}) {
  const { t, i18n } = useTranslation('messaging')
  const localId = useThisDeviceId()
  const phone = useMobileShell()
  const { devices, refresh } = useDevicesStore()
  useReadContacts()
  const contacts = useContactList()
  const home = valueOf(useReplica(homeDirectory, readOnly ? null : []))
  const [busy, setBusy] = useState(false)
  const machines = groupFolderMachines(devices, localId)
  const groups = groupFolders(valueOf(mounts) ?? [], machines, i18n.language, t('group.folders.local'))
  const countAgents = countGroupFolderAgents(contacts, agents, ownerId, machines)
  const empty = mounts.state === 'value' && groups.length === 0

  async function runFolderAction(change: () => Promise<void>) {
    setBusy(true)
    onError(null)
    try {
      await change()
    } catch (error) {
      onError(groupPanelError(error, 'chat/group-folders'))
    } finally {
      setBusy(false)
    }
  }

  function open({ deviceId, path }: GroupMount) {
    if (phone && !openInSession) return openPhoneFolder(deviceId, path)
    const viewState = { root: 'workspace', workspace: folderWorkspace(deviceId, path), folder: null, revealRequest: crypto.randomUUID() }
    if (openInSession) return void runFolderAction(() => openInSession(viewState))
    openPanelItem(chatId, folderItem(), { viewState })
  }

  function add(deviceId: string) {
    void runFolderAction(async () => {
      const path = deviceId === localId
        ? await rpc.app.openSelectDirectoryDialog({ title: t('group.folders.add'), message: t('group.folders.pickMessage') })
        : await findRemoteHostsBridge()?.pickFolder(deviceId, '~')
      if (path) await mountFolder({ deviceId, chatId, path })
    })
  }

  const agentPage = headerActions !== undefined
  const addMenu = (centered: boolean) => readOnly ? null : <AddFolderMenu localId={localId} busy={busy} centered={centered} onPick={add} />

  return (
    <div data-testid="group-folders">
      {agentPage ? headerActions && !readOnly && createPortal(
        <AddFolderMenu localId={localId} busy={busy} centered={false} iconOnly onPick={add} />, headerActions,
      ) : <div className="flex min-h-8 items-center justify-between gap-2">
        <h2 className="text-[length:var(--font-caption)] font-medium text-[var(--muted-fg)]">{t('group.folders.mine')}</h2>
        {!empty && addMenu(false)}
      </div>}
      {mounts.state === 'unknown' && <Unknown className="mt-3 w-[12ch]" />}
      {empty && (
        // Spaced by the column's gap and the glyph's and button's own margins: a margin on a <p> here is zeroed by the
        // chat transcript's unlayered element reset once that loads.
        <div className="flex flex-col items-center gap-1 px-3 py-9 text-center" data-testid="group-folders-empty">
          <Folder size={28} aria-hidden className="mb-2 text-[var(--faint-fg)]" />
          <p className="text-[length:var(--font-body)] font-medium">{t('group.folders.empty')}</p>
          <p className="text-[length:var(--font-caption)] leading-[var(--lh-caption)] text-[var(--muted-fg)]">{t('group.folders.emptyHint')}</p>
          {!agentPage && addMenu(true)}
        </div>
      )}
      <MachineConnectionNotice content="folders" issues={groups.filter(group => !group.online).map(group => ({
        id: group.key, name: group.label, offline: group.offline, cached: true,
      }))} onRetry={async ids => {
        await refresh()
        const reading = devicesModel.peek()
        if (reading.state !== 'value' || reading.error) return false
        const current = groupFolderMachines(reading.value, localId)
        return ids.every(id => groups.find(group => group.key === id)?.folders.some(folder =>
          current.endpoint(folder.deviceId)?.device.is_online === true))
      }} />
      {groups.map(group => (
        <FolderMachine key={group.key} collapsible={agentPage} heading={<>
            <Monitor size={16} aria-hidden className="shrink-0 text-[var(--muted-fg)]" />
            <span className="min-w-0 truncate text-[length:var(--font-body)] font-medium" title={group.label}>{group.label}</span>
            {phone && group.offline && <span className="shrink-0 text-[length:var(--font-caption)] text-[var(--muted-fg)]">{t('connection.computerOffline', { ns: 'common' })}</span>}
            {group.online && <span role="img" aria-label={t('group.folders.online')} className="size-1.5 shrink-0 rounded-full bg-[var(--ok)]" />}
            <span className="ms-auto shrink-0 text-[length:var(--font-caption)] text-[var(--muted-fg)]">{t('group.folders.folderCount', { count: group.folders.length })}</span>
          </>}>
          {group.folders.map(mount => {
            const count = countAgents(group.key, mount.path)
            return (
              <FolderRow key={JSON.stringify([mount.deviceId, mount.path])} mount={mount}
                path={group.local ? folderPath(mount.path, home) : mount.path}
                agentCount={count ? t('group.folders.agentCount', { count }) : t('group.folders.noAgents')}
                offline={!group.online} busy={busy}
                onOpen={group.online ? () => open(mount) : undefined}
                onRemove={readOnly ? undefined : () => void runFolderAction(
                  () => unmountFolder({ deviceId: mount.deviceId, chatId, path: mount.path }),
                )}
              />
            )
          })}
        </FolderMachine>
      ))}
    </div>
  )
}

function FolderMachine({ collapsible, heading, children }: { collapsible: boolean; heading: ReactNode; children: ReactNode }) {
  const [expanded, setExpanded] = useState(false)
  return <section className="mt-1" data-testid="group-folder-machine">
    {collapsible ? <button type="button" data-testid="agent-folder-toggle" aria-expanded={expanded}
      className="flex min-h-11 w-full items-center gap-2 rounded-[var(--radius-control)] text-start hover:bg-[var(--hover)] active:bg-[var(--hover)]"
      onClick={() => setExpanded(value => !value)}>{heading}</button>
      : <div className="flex min-h-9 items-center gap-2">{heading}</div>}
    {(!collapsible || expanded) && children}
  </section>
}

function FolderRow({ mount, path, agentCount, offline, busy, onOpen, onRemove }: {
  mount: GroupMount
  path: string
  agentCount: string
  offline: boolean
  busy: boolean
  onOpen?: () => void
  onRemove?: () => void
}) {
  // The text makes room for ⋯ while the row is hovered or focused, and while its menu is open (the pointer is then in
  // the menu, off the row). The open state is the row's own: a `:has()` off the styled element widens invalidation.
  const [menuOpen, setMenuOpen] = useState(false)
  const Content = onOpen ? 'button' : 'div'
  return (
    <div data-testid="group-folder-row" data-menu-open={menuOpen || undefined} className="group/row relative -me-2 flex min-h-11 items-center rounded-[var(--radius-control)] ps-6 pe-2 hover:bg-[var(--hover)]">
      <Content {...(onOpen ? { type: 'button' as const, onClick: onOpen, 'data-testid': 'group-folder-open' } : {})}
        className={cn('flex min-w-0 flex-1 items-center gap-2', onOpen && 'self-stretch text-start', offline && 'opacity-60',
          onRemove && 'group-hover/row:pe-9 group-row-kbd-focus:pe-9 group-data-[menu-open]/row:pe-9')}>
        <Folder size={16} aria-hidden className="shrink-0 text-[var(--muted-fg)]" />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[length:var(--font-body)] leading-5" title={folderName(mount.path)}>{folderName(mount.path)}</span>
          <span className="truncate text-[length:var(--font-caption)] leading-4 text-[var(--muted-fg)]" title={mount.path}>{path}</span>
        </div>
        <span className="shrink-0 text-[length:var(--font-caption)] text-[var(--muted-fg)]">{agentCount}</span>
      </Content>
      {onRemove && <RemoveFolderMenu name={folderName(mount.path)} busy={busy} onRemove={onRemove} onOpenChange={setMenuOpen} />}
    </div>
  )
}

function AddFolderMenu({ localId, busy, centered, onPick, iconOnly }: {
  iconOnly?: boolean
  localId: string | null
  busy: boolean
  centered: boolean
  onPick: (deviceId: string) => void
}) {
  const { t, i18n } = useTranslation('messaging')
  const devices = useSyncExternalStore(subscribeRemoteHostDevices, readRemoteHostDevices)
  const choices = pickableWorkDevices(devices, i18n.language, localId)
  const addMachine = findRemoteHostsBridge()?.openAddMachine
  const { search, shown } = useMenuSearch(choices, device => device.label)
  return (
    <DropdownMenu.Root onOpenChange={open => { if (!open) search?.onChange('') }}>
      <DropdownMenu.Trigger data-testid="group-folder-add" disabled={busy}
        render={iconOnly ? <IconButton size="lg" aria-label={t('group.folders.add')} title={t('group.folders.add')}><Plus /></IconButton>
          : <Button variant="ghost" size="sm" className={centered
          ? 'mt-3 bg-[var(--muted)] text-[var(--fg)]'
          : '-me-2 min-h-7 gap-1 px-2 text-[length:var(--font-caption)] leading-[var(--lh-caption)] text-[var(--muted-fg)] max-[719px]:min-h-7'}>
          <Plus size={14} aria-hidden />{t('group.folders.add')}
        </Button>} />
      <DropdownMenu.Content align={centered ? 'center' : 'end'} className={searchableMenuClassName}>
        {search && <MenuSearch {...search} />}
        <div className={menuGroupLabel}>{t('group.folders.addOn')}</div>
        <MenuItem data-testid="group-folder-device" disabled={!localId} icon={<Monitor size={14} />}
          onClick={() => { if (localId) onPick(localId) }}>
          {t('group.folders.local')}
        </MenuItem>
        {shown.map(device => (
          <MenuItem key={device.id} data-testid="group-folder-device" disabled={!hostAcceptsWork(device)}
            icon={<Monitor size={14} />} title={device.label} onClick={() => onPick(device.id)}>
            <MenuRowName state={<span className={menuRowStateClassName}>
              {hostAcceptsWork(device) ? t('group.folders.online') : t('group.folders.offline')}
            </span>}>{device.label}</MenuRowName>
          </MenuItem>
        ))}
        {addMachine && <>
          <MenuSeparator />
          <MenuItem icon={<Plus size={14} />} onClick={addMachine}>{t('group.folders.addDevice')}</MenuItem>
        </>}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  )
}

function RemoveFolderMenu({ name, busy, onRemove, onOpenChange }: { name: string; busy: boolean; onRemove: () => void; onOpenChange: (open: boolean) => void }) {
  const { t } = useTranslation('messaging')
  return (
    <DropdownMenu.Root onOpenChange={open => onOpenChange(open)}>
      <DropdownMenu.Trigger data-testid="group-folder-more"
        render={<IconButton size="sm" aria-label={t('group.folders.more', { name })} disabled={busy}
          className="pointer-events-none absolute end-1 top-1/2 -translate-y-1/2 opacity-0 group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-row-kbd-focus:opacity-100 data-popup-open:opacity-100"><MoreHorizontal /></IconButton>} />
      <DropdownMenu.Content align="end">
        <MenuItem danger icon={<Folder size={14} />} onClick={onRemove}>{t('group.folders.remove')}</MenuItem>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  )
}
