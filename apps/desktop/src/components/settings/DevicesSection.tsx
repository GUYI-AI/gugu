import { atCapacity, useLimitItems } from '@/lib/usage/useLimitItems'
import { resourceUsage } from '@/lib/usage/resources'
import { notifyCopied } from '@/lib/copyFeedback'
import { billingLinksAvailable } from '../../lib/appLinks'
import { useAccountCanPurchase } from '../../lib/billing/purchaseFact'
import { refreshFailure, useReplica, type Reading, retryOf } from '../../lib/replica'
import { Unknown } from '../ui/Unknown'
import { messageForUser } from '@/lib/userFacingError';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { isDeviceOnline } from '@gugu/core/shared/enums/deviceModels'
import type { Device } from '@gugu/core/shared/types/chat'
import { formatBytes, serverSupportsConfirmedRestart, type ServerMachineNotice } from '@gugu/core/cloud/serverMachineHealth'
import { REMOTE_TUNNEL_OPEN } from '@gugu/core/cloud/remoteTunnel'
import { AUTOMATION_TEST_IDS } from '../../lib/automationDom'
import { formatRelativeTime } from '../../lib/relativeTime'
import {
  deviceRowModel,
  canRestartServerUpdate,
  filterDevices,
  hasOtherMachines,
  type DeviceFilter,
  type DeviceRowModel,
} from '../../lib/deviceRowModel'
import { rendererLogger } from '../../lib/log'
import { useMobileShell } from '../../hooks/useMobileShell'
import { useSshSignInStates } from '../../hooks/useSshSignInStates'
import { useSshLinkProblems, useSshUpgrades } from '../../hooks/useSshLinkProblems'
import { sshMachineAddresses, sshMachineIdsOf, watchSshMachineAddresses } from '../../lib/sshMachineAddresses'
import { sshLinkFacts, reportedSshUpdate } from '../../lib/sshLinkOnline'
import { disconnectSshDevice } from '../../lib/sshLinkChannel'
import { readServerVersionSwitchBusyAgents, retryServerVersionMatch, restartServerVersionNow, type VersionRestartResult } from '../../lib/serverVersionRetry'
import type { SshLinkFailure } from '../../../shared/ssh-link'
import type { SshSignInState } from '../../../shared/server-ssh-machines'
import { useDevicesStore } from '../../store/devicesContext'
import { platform } from '../../platform'
import { desktopIpc } from '../../platform/desktopIpc'
import { ChevronDown, ChevronRight, Monitor, Server, Smartphone, Copy, Pencil, Plus, RefreshCw, SquarePen, Trash2, Unplug } from '@/lib/icons'
import { canOpenNewSessionOnDevice, canReconnectDevice, openNewSessionOnDevice, reconnectDevice } from '../../lib/sessionpageNewSessionBridge'
import { useToast } from '../toastContext'
import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import { DropdownMenu, MenuItem, MenuSeparator } from '../ui/Menu'
import { SearchField } from '../ui/SearchField'
import { SegmentedTabs } from '../ui/SegmentedTabs'
import { cn } from '../../lib/cn'
import { AddServerPanel, type AddServerMethod, type AddedServer } from './AddServerPanel'
import { InlineAction } from './addServer/InlineAction'
import { useSessionMessages } from '@/session/renderer/localization/use-session-messages'
import { useDeviceBootNotice } from './DeviceBootNotice'
import { DeviceRecoveryPanel, type DeviceRecoveryProps } from './DeviceRecoveryPanel'
import { DeviceRecoveryStatus } from './DeviceRecoveryStatus'
import { supersededBy } from '../../lib/deviceSuperseded'
import { consumeAddServerIntent } from '../../lib/addServerIntent'
import { useSelect } from '../../lib/selectStore'
import { deviceRecoveryTarget, consumeDeviceActionsIntent } from '../../lib/deviceActionsIntent'
import { useDeviceRemoval } from './useDeviceRemoval'
import { SettingsGroup, SettingsNote, SettingsPage } from './SettingsPrimitives'
import { DeviceActionsPage } from './DeviceActionsPage'
import { deviceAcceptsWork } from '@gugu/core/cloud/cloudComputer'
import { canRemoveDevice, withoutCloudComputer } from '../../lib/cloudComputerDevice'
import { deviceMachineFor, deviceMachines } from '@gugu/core/shared/deviceMachines'
import { useDeviceMachineSections } from '../../lib/deviceMachines'
import { DeviceMachineArchive } from '../devices/DeviceMachineArchive'
import { InlineNameInput } from '../ui/InlineNameInput'
import { cloudSnapshotOf, useCloudComputer } from '../../lib/cloudComputer'
import { metadataSeparator } from '@/i18n/format'
import { AwaitingNetwork } from '@/components/connection/LinkDown'
import { OnComputer, OnPhone, ReadFailed } from '@/components/ui/ReadFailed'

const log = rendererLogger('devices')

const DEVICE_LIST_CLASS = 'gg-settings-device-list'
const DEVICE_LIST_PRESENTATION = {
  phone: { search: 'min-w-0 flex-1', filter: 'pill', page: 'gg-phone-device-list' },
  desktop: { search: 'min-w-0 flex-1', filter: 'underline', page: undefined },
} as const

const deviceListPresentation = (mobile: boolean) => DEVICE_LIST_PRESENTATION[mobile ? 'phone' : 'desktop']

export function DevicesSection({
  onUpgrade,
}: {
  /** #6264 添加机器碰到机器上限时句尾的「升级会员」:切到「设置 → 订阅」。 */
  onUpgrade?: () => void
} = {}) {
  const { t } = useTranslation('settings')
  // The upgrade offered at the machine limit follows it (billingLinksAvailable).
  useAccountCanPurchase()
  const mobile = useMobileShell()
  const presentation = deviceListPresentation(mobile)
  const { toast } = useToast()
  const { devices: deviceRows, phones, loading, error, refresh, rename } = useDevicesStore()
  const cloudComputer = useCloudComputer()
  // Disk bytes are on-demand state; the revision journal only announces warning transitions.
  useEffect(() => { void refresh() }, [refresh])
  const allDevices = useMemo(() => [...deviceRows, ...(phones ?? [])], [deviceRows, phones])
  // #7199 个人助理住的那台云端宿主不在这一页(owner 10-15:用户看不到它住在哪);开通、叫醒、关闭都在「助理」App 里。
  const cloudDeviceId = cloudSnapshotOf(cloudComputer)?.deviceId ?? null
  const machines = useMemo(() => deviceMachines(withoutCloudComputer(allDevices, cloudDeviceId)), [allDevices, cloudDeviceId])
  const [inspectedEndpoint, setInspectedEndpoint] = useState<string | null>(null)
  const devices = useMemo(() => machines.map(machine =>
    machine.configurations.find(device => device.device_id === inspectedEndpoint) ?? machine.device
  ), [machines, inspectedEndpoint])
  // A reinstall or a new data directory leaves the old row behind: the online row that may have replaced it (a hint only).
  const replaced = useMemo(() => supersededBy(devices), [devices])
  const usage = useLimitItems(['devices', 'tunnels'])
  const devicesUsed = usage?.find(item => item.key === 'devices')
  const deviceCount = devicesUsed?.limit != null
    ? t('usage.resources.machines', { amount: `${devicesUsed.used}/${devicesUsed.limit}` }) : null
  const { addressOf, openRemove, openUninstall, openVersions, configurationActions, dialogs } =
    useDeviceRemoval(machines, { onRemoved: () => { void resourceUsage.refresh(null) } })

  const [renamingId, setRenamingId] = useState<string | null>(null)
  const canAddServer = desktopIpc() !== null
  // 从会话页新建框的「添加一台机器」进来时,直接把「选一种装法」的菜单打开(远程隧道没开放时只有一种,直接展开它)。
  const [addMenuFromIntent] = useState(() => consumeAddServerIntent() && canAddServer)
  // 正在用哪种装法添加(同一时间只展开一块)。
  const [addingServer, setAddingServer] = useState<AddServerMethod | null>(() =>
    addMenuFromIntent && !REMOTE_TUNNEL_OPEN ? 'ssh' : null
  )
  // #6264 设备行上点了「重新登录」的那台(经 SSH 走同一套装机流程;已装好的机器上就是只登录)。
  const [relogin, setRelogin] = useState<{ deviceId: string; address: string } | null>(null)
  const nameWhenAppears = useNameWhenAppears(devices, rename)
  const onServerAdded = useCallback((added: AddedServer) => {
    setAddingServer(null)
    void resourceUsage.refresh(null)
    if (added.deviceId && added.name) nameWhenAppears({ deviceId: added.deviceId, name: added.name })
  }, [nameWhenAppears])
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<DeviceFilter>('all')
  // #7199 助理主页点设备直接进入「能做的事」，返回时恢复列表焦点。
  const [actionsFor, setActionsFor] = useState<string | null>(() => consumeDeviceActionsIntent())
  const actionsReturn = useRef<string | null>(null)
  useEffect(() => {
    if (!actionsFor && actionsReturn.current) {
      const row = document.getElementById(`settings-device-row-${actionsReturn.current}`)
      row?.querySelector<HTMLElement>('[data-device-permissions]')?.focus()
      actionsReturn.current = null
    }
  }, [actionsFor])
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const recoveryTarget = useSelect(deviceRecoveryTarget, value => value)

  // 离线的 SSH 机器:问清是没开机 / 连不上,还是登录没了(照 VS Code Tunnels / Tailscale「Expired」)。
  const signIns = useSshSignInStates(devices, addressOf)
  // 远程 SSH 的机器:在线与否、要不要先登录,只看这台电脑到它的设备连接(与侧栏、顶上卡片同一个读数)。
  const linkProblems = useSshLinkProblems()
  const upgrades = useSshUpgrades()
  // SSH machines unreadable: said once above the list with a retry (❌ a placeholder forever).
  watchSshMachineAddresses()
  const sshMachines = useReplica(sshMachineAddresses, [])
  const sshMachineIds = sshMachines.state === 'value' ? sshMachineIdsOf(sshMachines.value) : null
  const showTools = hasOtherMachines(devices)
  const visible = useMemo(
    () => (showTools ? filterDevices(devices, { query, filter, sshAddress: addressOf }) : devices),
    [showTools, devices, query, filter, addressOf],
  )
  const { archived } = useDeviceMachineSections(machines)
  const [archiveOpen, setArchiveOpen] = useState(false)
  const archivedIds = new Set(archived.flatMap(machine => machine.configurations.map(device => device.device_id)))
  const visibleActive = visible.filter(device => !archivedIds.has(device.device_id))
    .sort((a, b) => Number(b.is_current_device === true) - Number(a.is_current_device === true))
  const visibleArchived = visible.filter(device => archivedIds.has(device.device_id))
  useEffect(() => {
    if (!recoveryTarget || loading || error) return
    const target = deviceMachineFor(machines, recoveryTarget)
    if (!target) {
      deviceRecoveryTarget.set(null)
      toast(t('devices.link.deviceGone'), 'info')
      return
    }
    if (actionsFor || filter !== 'all' || query || inspectedEndpoint !== recoveryTarget) {
      setActionsFor(null)
      setFilter('all')
      setQuery('')
      setInspectedEndpoint(recoveryTarget)
      return
    }
    if (!archiveOpen && archived.some(machine => machine.key === target.key)) {
      setArchiveOpen(true)
      return
    }
    const row = document.getElementById(`settings-device-row-${recoveryTarget}`)?.querySelector<HTMLButtonElement>('[data-testid="settings-device-summary"]')
    if (row) {
      setExpandedId(recoveryTarget)
      row.focus()
      deviceRecoveryTarget.set(null)
    }
  }, [recoveryTarget, actionsFor, filter, query, machines, inspectedEndpoint, loading, error, archived, archiveOpen, toast, t])
  const onlineCount = devices.filter((d) => deviceAcceptsWork(d)).length
  const filterItems = useMemo(() => [
    { value: 'all' as const, label: t('devices.filter.all', { n: devices.length }) },
    { value: 'online' as const, label: t('devices.filter.online', { n: onlineCount }) },
    { value: 'offline' as const, label: t('devices.filter.offline', { n: devices.length - onlineCount }) },
  ], [t, devices.length, onlineCount])

  const copyAddress = useCallback(async (address: string) => {
    try { await platform.writeClipboardText(address); notifyCopied(t('devices.copied')) }
    catch (error) { log.error({ error }, 'device address copy failed'); toast(t('actions.copyFailed', { ns: 'common' }), 'error', messageForUser(error)) }
  }, [toast, t])

  const actionsMachine = deviceMachineFor(machines, actionsFor)
  if (actionsMachine) {
    const { device: actionsDevice, configurations } = actionsMachine
    return <><DeviceActionsPage device={actionsDevice} configurations={configurations}
      configurationActions={configurationActions}
      isThisDevice={actionsDevice.is_current_device === true} onBack={() => setActionsFor(null)} />{dialogs}</>
  }

  const renderRow = (device: Device) => {
    const address = addressOf(device.device_id)
    return <DeviceRow
      key={device.device_id}
      expanded={expandedId === device.device_id}
      onExpand={open => setExpandedId(open ? device.device_id : null)}
      device={device}
      configurationCount={deviceMachineFor(machines, device.device_id)!.configurations.length}
      model={deviceRowModel(device, address, cloudDeviceId)}
      editing={renamingId === device.device_id}
      onStartRename={() => setRenamingId(device.device_id)}
      onRename={(next) => rename(device.device_id, next)}
      // A save can answer after another device's rename has begun: it ends only its own.
      onEndRename={() => setRenamingId(current => current === device.device_id ? null : current)}
      onCopyAddress={(address) => void copyAddress(address)}
      onRemove={() => openRemove(device)}
      onRemoveVersions={() => openVersions(device)}
      replacedBy={replaced.get(device.device_id) ?? null}
      onUninstall={() => openUninstall(device)}
      onOpenActions={() => { actionsReturn.current = device.device_id; setActionsFor(device.device_id) }}
      signIn={signIns.get(device.device_id) ?? null}
      sshLink={sshMachines.state === 'unknown' ? 'unknown' : sshMachineIds?.has(device.device_id) ? (linkProblems.has(device.device_id) ? linkProblems.get(device.device_id) : 'checking') : undefined}
      upgradePercent={upgrades.get(device.device_id) ?? null}
      onRetryVersionMatch={() => retryServerVersionMatch(device.device_id)}
      onRestartVersionNow={(version) => restartServerVersionNow(device.device_id, version, serverSupportsConfirmedRestart(device.capabilities))}
      onRelogin={canAddServer && address
        ? () => {
            setRelogin({ deviceId: device.device_id, address })
            setAddingServer('ssh')
          }
        : undefined}
    />
  }

  const renderTools = () => <>
    {(showTools || (canAddServer && !addingServer)) && (
      <div className="gg-device-tools" data-testid="settings-devices-tools">
        {showTools && <SearchField
          className={presentation.search}
          value={query}
          placeholder={t('devices.search')}
          onChange={(e) => setQuery(e.currentTarget.value)}
          clearLabel={t('devices.cancel')}
          onClear={() => setQuery('')}
          data-testid="settings-devices-search"
        />}
        {canAddServer && !addingServer && <AddServerButton defaultOpen={addMenuFromIntent} onPick={setAddingServer} />}
      </div>
    )}
    {usage?.map(item => item.warning && !atCapacity(item) && item.message
      ? <div key={item.key} role="status" className="text-[length:var(--font-caption)] text-[var(--text-secondary)]">{item.message}</div>
      : null)}
    {showTools && <div className="flex items-center gap-2">
      <SegmentedTabs items={filterItems} value={filter} onChange={setFilter} variant={presentation.filter} ariaLabel={t('devices.filter.label')} />
      {deviceCount && <span data-testid="device-capacity" className="ms-auto shrink-0 text-[length:var(--font-caption)] text-[var(--text-secondary)]">{deviceCount}</span>}
    </div>}
  </>

  return (
    <SettingsPage data-testid={AUTOMATION_TEST_IDS.settingsDevicesPane} className={presentation.page}>
      {addingServer && (
        <AddServerPanel
          key={relogin?.deviceId ?? 'add'}
          method={addingServer}
          checkCapacity={atCapacity(devicesUsed) || (addingServer === 'tunnel' && atCapacity(usage?.find(item => item.key === 'tunnels')))}
          onMethodChange={setAddingServer}
          onClose={() => { setAddingServer(null); setRelogin(null) }}
          onAdded={(added) => { setRelogin(null); onServerAdded(added) }}
          onUpgrade={!mobile && billingLinksAvailable() ? onUpgrade : undefined}
          relogin={relogin ?? undefined}
        />
      )}

      <DeviceListFailures listFailed={Boolean(error)} sshFailed={Boolean(refreshFailure(sshMachines))} listed={devices.length > 0}
        onRetry={() => void refresh()} onRetrySsh={retryOf(sshMachines)} />

      {loading && devices.length === 0 && <AwaitingNetwork><SettingsNote>{t('devices.loading')}</SettingsNote></AwaitingNetwork>}

      {renderTools()}
      {(visibleActive.length > 0 || visibleArchived.length > 0) && <SettingsGroup>
        <div className={cn(DEVICE_LIST_CLASS, visibleActive.length === 0 && 'hidden')} role="list">
          {visibleActive.map(renderRow)}
        </div>
        <DeviceMachineArchive expanded={archiveOpen} onExpand={setArchiveOpen} count={visibleArchived.length} listClassName={DEVICE_LIST_CLASS}>{visibleArchived.map(renderRow)}</DeviceMachineArchive>
      </SettingsGroup>}
      <DeviceListMessages addingServer={Boolean(addingServer)} mobile={mobile} showTools={showTools} visibleCount={visible.length} />

      {dialogs}
    </SettingsPage>
  )
}

/** A computer says each list that was not read; a phone says it once, one tap reading both. */
function DeviceListFailures({ listFailed, sshFailed, listed, onRetry, onRetrySsh }: {
  listFailed: boolean
  sshFailed: boolean
  listed: boolean
  onRetry: () => void
  onRetrySsh: (() => Promise<void>) | undefined
}) {
  const { t } = useTranslation('settings')
  if (!listFailed && !sshFailed) return null
  const message = t(listFailed ? 'devices.listFailed' : 'devices.sshListFailed')
  return <>
    <OnPhone><ReadFailed kind={listed ? 'block' : 'page'} message={message} onRetry={async () => { onRetry(); await onRetrySsh?.() }} /></OnPhone>
    <OnComputer>
      {listFailed && <ReadFailed kind="block" message={t('devices.listFailed')} onRetry={onRetry} />}
      {sshFailed && <ReadFailed kind="block" message={t('devices.sshListFailed')} onRetry={onRetrySsh} />}
    </OnComputer>
  </>
}

function DeviceListMessages({ addingServer, mobile, showTools, visibleCount }: {
  addingServer: boolean
  mobile: boolean
  showTools: boolean
  visibleCount: number
}) {
  const { t } = useTranslation('settings')
  return <>
    {!addingServer && (!showTools || mobile) && <NoOtherDevice footer={showTools} />}
    {showTools && visibleCount === 0 && (
      <div className="text-[length:var(--font-body)] text-[var(--muted-fg)]" data-testid="settings-devices-no-match">{t('devices.noMatch')}</div>
    )}
  </>
}

/** Said only of a list that was read. */
function NoOtherDevice({ footer }: { footer: boolean }) {
  const { t } = useTranslation('settings')
  const { loading, error } = useDevicesStore()
  return loading || error ? null : <SettingsNote data-testid={footer ? 'settings-devices-footer' : 'settings-devices-empty'}>{t('devices.empty.hint')}</SettingsNote>
}

function AddServerButton({ onPick, defaultOpen }: {
  onPick: (method: AddServerMethod) => void
  defaultOpen: boolean
}) {
  const { t } = useTranslation('settings')
  const [open, setOpen] = useState(defaultOpen)
  // Picking an installer transfers focus to its form. Dismissing the menu returns to Add.
  const pickedRef = useRef(false)
  const trigger = <Button data-testid="settings-add-server-button" onClick={REMOTE_TUNNEL_OPEN ? undefined : () => onPick('ssh')}>
    <Plus size={15} />{t('devices.addServer.open')}
  </Button>
  if (!REMOTE_TUNNEL_OPEN) return trigger
  const item = (method: AddServerMethod) => (
    <MenuItem data-testid={`settings-add-server-${method}`} onClick={() => { pickedRef.current = true; onPick(method) }}>
      <span className="flex flex-col gap-[2px]">
        <span className="text-[var(--fg)]">{t(`devices.addServer.method.${method}`)}</span>
        <span className="text-[length:var(--font-caption)] leading-[1.4] whitespace-normal text-[var(--muted-fg)]">
          {t(`devices.addServer.method.${method}Hint`)}
        </span>
      </span>
    </MenuItem>
  )
  return (
    <DropdownMenu.Root open={open} modal={false} onOpenChange={(next) => { if (next) pickedRef.current = false; setOpen(next) }}>
      <DropdownMenu.Trigger aria-haspopup="menu" render={trigger} />
      <DropdownMenu.Content
        side="bottom"
        align="end"
        sideOffset={4}
        zIndex="var(--z-settings-modal)"
        aria-label={t('devices.addServer.method.label')}
        className="w-[320px] min-w-0 max-w-[320px]"
        finalFocus={() => !pickedRef.current}
      >
        {item('ssh')}
        {item('tunnel')}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  )
}

/** 等多久:装好到它自己上线注册,通常几秒;一分钟还没出现就不等了(名字随时能在「⋯」里改)。 */
const NAME_WAIT_MS = 60_000

/** 装机面板收起后，等新机器注册再用 SSH 别名改名。失败时保留默认名。 */
function useNameWhenAppears(devices: readonly Device[], rename: (deviceId: string, label: string) => Promise<void>) {
  const [pending, setPending] = useState<{ deviceId: string; name: string } | null>(null)
  const started = useRef<string | null>(null)
  const targetLabel = devices.find(device => device.device_id === pending?.deviceId)?.label

  useEffect(() => {
    if (!pending) return
    const timer = setTimeout(() => setPending((current) => (current === pending ? null : current)), NAME_WAIT_MS)
    return () => clearTimeout(timer)
  }, [pending])

  useEffect(() => {
    if (!pending || targetLabel === undefined) return
    if (targetLabel === pending.name) { setPending(null); return }
    if (started.current === pending.deviceId) return
    started.current = pending.deviceId
    rename(pending.deviceId, pending.name).then(
      () => setPending(null),
      (err: unknown) => {
        log.error({ err: String((err as { message?: unknown } | null | undefined)?.message ?? err), deviceId: pending.deviceId }, 'name new server failed')
        setPending(null)
      },
    )
  }, [pending, targetLabel, rename])

  return useCallback((next: { deviceId: string; name: string }) => {
    started.current = null
    setPending(next)
  }, [])
}

// Owner 10-28: show the likely replacement and ask before removal. Tap reveals the explanation on phones, where hover is unavailable.
function ReplacedHint({ by, onRemove }: { by: Device; onRemove: () => void }) {
  const { t } = useTranslation('settings')
  const [open, setOpen] = useState(false)
  const why = t('devices.replaced.why', { name: by.label })
  return (
    <div className="mt-[3px] text-[length:var(--font-caption)] text-[var(--muted-fg)]" data-testid="settings-device-replaced">
      <Button
        variant="ghost"
        title={why}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="inline h-auto min-h-0 max-[719px]:min-h-0 border-0 p-0 align-baseline text-left text-[length:inherit] leading-[inherit] font-[inherit] text-[var(--muted-fg)] underline decoration-dotted underline-offset-2 hover:not-data-disabled:bg-transparent"
        data-testid="settings-device-replaced-hint"
      >
        {t('devices.replaced.hint', { name: by.label })}
      </Button>
      {' '}<InlineAction onClick={onRemove} testId="settings-device-replaced-remove">{t('devices.replaced.remove')}</InlineAction>
      {open && <div className="mt-[3px] leading-[1.5]" data-testid="settings-device-replaced-why">{why}</div>}
    </div>
  )
}

function DeviceRow({
  device, model, configurationCount, expanded, onExpand,
  editing, onStartRename, onRename, onEndRename,
  onCopyAddress, onRemove, onRemoveVersions, replacedBy, onUninstall, onOpenActions,
  signIn, sshLink, upgradePercent, onRetryVersionMatch, onRestartVersionNow, onRelogin,
}: {
  expanded: boolean
  onExpand: (open: boolean) => void
  device: Device
  model: DeviceRowModel
  configurationCount: number
  editing: boolean
  onStartRename: () => void
  onRename: (next: string) => Promise<void>
  onEndRename: () => void
  onCopyAddress: (address: string) => void
  onRemove: () => void
  /** ≥2 个版本时的「移除」:打开版本列表,逐个移除(当前这台除外)。 */
  onRemoveVersions: () => void
  /** The online row this one may have been replaced by (lib/deviceSuperseded): said, with a way to remove it. */
  replacedBy: Device | null
  onUninstall: () => void
  /** #7199 这台设备能做的事(能被助理调用的动作)。 */
  onOpenActions: () => void
  /** 离线的 SSH 机器上这个账号还登着没有(问不到 = null / unknown,照旧只说离线)。 */
  signIn: Reading<SshSignInState> | null
  /** #6264 远程 SSH 那台此刻设备连接的问题(没有 = 连着);其它机器 null。 */
  /** Its SSH link from this desktop; undefined = not an SSH machine here; 'unknown' = the SSH machine list is not read yet. */
  sshLink?: SshLinkFailure | null | 'unknown' | 'checking'
  /** 正在替它升级时的进度百分比(不知道总量 = null)。 */
  upgradePercent?: number | null
  /** #6264 那台机器换成和桌面匹配的版本没成(心跳报 server_update.failed):请它再试一次。 */
  onRetryVersionMatch?: () => Promise<boolean>
  onRestartVersionNow?: (version: string) => Promise<VersionRestartResult>
  /** 经 SSH 重新登录(只有这台桌面记着怎么 SSH 过去的机器有)。 */
  onRelogin?: () => void
}) {
  const { t } = useTranslation('settings')
  const { toast } = useToast()
  const { translate } = useSessionMessages()
  const [menuOpen, setMenuOpen] = useState(false)
  const [renameFailed, setRenameFailed] = useState('')
  // 「改名」同「添加一台机器」:选中后菜单入口随即卸掉、改名框自己接焦点,菜单关上时❌ 再归还焦点(理由见 AddServerButton)。
  const renamingRef = useRef(false)
  const lastSeen = formatRelativeTime(device.last_seen_at, { mode: 'elapsed', dateAfterDays: 30 })
  const update = model.update
  // 点了「重试」、那台机器的心跳还没报回新状态之前:先说「正在更新」;报回来(不再是这一次失败)就让位给它。
  const failedUpdate = device.is_online && update?.state === 'failed' ? update.version : null
  const [retriedFor, setRetriedFor] = useState<string | null>(null)
  const retrying = failedUpdate !== null && retriedFor === failedUpdate
  // 确认前查正在跑的 agent；重启进度以远端上报为准。
  const [asking, setAsking] = useState<{ busyAgents: number | null | undefined; sending?: true } | null>(null)
  const askRestart = () => {
    const question = { busyAgents: null }
    setAsking(question)
    void readServerVersionSwitchBusyAgents(device.device_id).then(busyAgents => {
      setAsking(current => current === question ? { ...question, busyAgents } : current)
    })
  }
  // 起不来的那一版只有确认重启能再试(普通「重试」解不开它的冷却):失败行给「现在重启更新」,❌ 给一颗按了没用的「重试」。
  const bootFailed = update?.state === 'failed' && update.reason === 'boot-failed'
  const { link, ssh, sshAddress, signInPending, signedOutText } = describeSignIn()
  const recovery = recoveryState()
  const restartTarget = restartableUpdate()
  const restarting = isRestarting()
  if (asking && !asking.sending && !restartTarget) setAsking(null)

  function restartableUpdate() {
    // Reconnecting servers cannot receive an immediate restart request.
    return update && (update.state === 'ready' || bootFailed) && device.is_online
      && (!link || link === 'waitingIdle' || link === 'confirmationRequired' || link === 'updateFailed')
      && canRestartServerUpdate(update, device.capabilities) ? update : null
  }

  function isRestarting() {
    const outcome = device.capabilities.server_update_outcome ?? update?.lastOutcome
    // Once the server reports the target version it is running again.
    return outcome?.kind === 'waiting' && !!update && update.version !== model.version
  }
  const summaryRef = useRef<HTMLButtonElement>(null)
  const focusedDetail = useRef<Element | null>(null)
  useLayoutEffect(() => {
    // Recovery can replace a focused action when the device reports its next state.
    if (focusedDetail.current && !focusedDetail.current.isConnected) {
      focusedDetail.current = null
      if (expanded && document.activeElement === document.body) summaryRef.current?.focus()
    }
  })
  useEffect(() => {
    if (!editing && renamingRef.current) {
      renamingRef.current = false
      if (document.activeElement === document.body) summaryRef.current?.focus()
    }
  }, [editing])
  function describeSignIn() {
    const sshAddress = model.connection.via === 'ssh' ? model.connection.address : null
    // 「登录已失效」「那台机器上已退出登录」替掉「上次在线」:机器是离线的,但真正的原因是这个,下一步是重新登录。
    const hasLink = sshLink !== undefined && sshLink !== 'unknown'
    const link = hasLink && sshLink !== 'checking' ? sshLinkFacts(true, reportedSshUpdate(device, sshLink), device.is_online).sshLink ?? null : null
    const signInState = !device.is_online && signIn?.state === 'value' ? signIn.value : null
    // SSH 名单或登录态尚未读到时，占位以免短暂显示「N 天前在线」。
    const signInPending = !device.is_online && sshLink !== 'notSignedIn' && (signIn?.state === 'unknown' || sshLink === 'unknown')
    const signedOut = sshLink === 'notSignedIn' || signInState?.state === 'signedOut' || signInState?.state === 'removed'
    const signedOutText = signedOut ? t('devices.loginState.signedOut')
      : signInState?.state === 'expired'
        ? t('devices.loginState.expired', { time: formatRelativeTime(signInState.at, { mode: 'elapsed', dateAfterDays: 30 }) }) : null
    const ssh = !!sshAddress || hasLink
    return { link, ssh, sshAddress, signInPending, signedOutText }
  }

  function recoveryState(): DeviceRecoveryProps['state'] {
    return link ?? (signedOutText ? 'notSignedIn' : sshLink === 'checking' ? 'checking'
      : !isDeviceOnline(device.status) ? 'connected' : update?.state === 'ready' ? 'waitingIdle'
      : update?.state === 'downloading' || update?.state === 'switching' ? 'updating'
      : failedUpdate ? 'updateFailed' : 'connected')
  }

  const connection = model.connection.via
  // A computer the account bought is called what it is; 「你的咕咕」 is the one the personal assistant lived on.
  const kind = t(device.cloud_computer_bought ? 'devices.kind.boughtComputer' : `devices.kind.${model.kind}`)
  const method = ssh || connection === 'sshElsewhere' ? t('devices.addServer.method.ssh')
    : model.kind === 'server' && connection === 'cloud' ? t('devices.via.tunnel') : null
  const bootNotice = useDeviceBootNotice(device)
  // The row has one status. A failed start, a replacement, an update that runs or failed and a broken link come first; then
  // the machine's own problem is named there, before an update that waits: that can wait for days with a full disk unseen.
  // This computer being too old is not that machine's to fix: only "needs attention".
  // An SSH machine that is still being retried counts as online for routing: only its heartbeat or its link says it is there.
  const heardNow = isDeviceOnline(device.status) || (ssh ? recovery === 'connected' : device.is_online)
  const reportedStatus = describeUpdateStatus()
  const { problem, ownProblem } = describeOwnProblem()
  const closeDetails = () => {
    onExpand(false)
    summaryRef.current?.focus()
  }
  const detailsId = `device-recovery-${device.device_id}`
  const renderRemovalItems = () => {
    const multiple = configurationCount > 1
    if (!multiple && (configurationCount !== 1 || !canRemoveDevice(device))) return null
    return <>
      <MenuSeparator />
      <MenuItem key={multiple ? "versions" : "device"} danger icon={<Unplug size={16} />}
        data-testid={multiple ? 'settings-device-remove-versions' : AUTOMATION_TEST_IDS.settingsDeviceRemoveButton}
        onClick={multiple ? onRemoveVersions : onRemove}>
        {t(multiple ? 'devices.menu.removeVersions' : 'devices.menu.remove')}
      </MenuItem>
      {!multiple && sshAddress && model.kind === 'server' && (
        <MenuItem danger data-testid="settings-device-uninstall-button" icon={<Trash2 size={16} />} onClick={onUninstall}>
          {t('devices.menu.uninstall')}
        </MenuItem>
      )}
    </>
  }

  const renderManagementMenu = () => {
    const canManageLink = model.kind !== 'this' && model.kind !== 'cloud' && !link
    return (
      <DropdownMenu.Root
        open={menuOpen}
        modal={false}
        onOpenChange={(open) => { if (open) renamingRef.current = false; setMenuOpen(open) }}
      >
        <DropdownMenu.Trigger
          data-testid="settings-device-menu-button"
          aria-haspopup="menu"
          render={<Button size="sm" variant="ghost">{t('devices.actions')}<ChevronDown size={12} /></Button>}
        />
        <DropdownMenu.Content
          side="bottom"
          align="start"
          sideOffset={4}
          zIndex="var(--z-settings-modal)"
          finalFocus={() => !renamingRef.current}
        >
          <MenuItem
            data-testid={AUTOMATION_TEST_IDS.settingsDeviceRenameButton}
            icon={<Pencil size={16} />}
            onClick={() => { renamingRef.current = true; setRenameFailed(''); onStartRename() }}
          >
            {t('devices.menu.rename')}
          </MenuItem>
          {canManageLink && deviceAcceptsWork(device) && canOpenNewSessionOnDevice() && (
            <MenuItem data-testid="settings-device-new-session" icon={<SquarePen size={16} />} onClick={() => openNewSessionOnDevice(device.device_id)}>
              {t('devices.addServer.newTask')}
            </MenuItem>
          )}
          {canManageLink && device.is_online && canReconnectDevice() && (
            <MenuItem data-testid="settings-device-reconnect" icon={<RefreshCw size={16} />} onClick={() => reconnectDevice(device.device_id)}>
              {t('devices.menu.reconnect')}
            </MenuItem>
          )}
          {sshAddress && sshLink === null && (
            <MenuItem icon={<Unplug size={16} />} data-testid="settings-device-ssh-disconnect" onClick={() => {
              void disconnectSshDevice(device.device_id).catch(error => toast(t('devices.link.disconnectFailed'), 'error', messageForUser(error)))
            }}>{translate('remoteHost.ssh.disconnect')}</MenuItem>
          )}
          {sshAddress && (
            <MenuItem data-testid="settings-device-copy-address" icon={<Copy size={16} />} onClick={() => onCopyAddress(sshAddress)}>
              {t('devices.menu.copyAddress')}
            </MenuItem>
          )}
          {renderRemovalItems()}
        </DropdownMenu.Content>
      </DropdownMenu.Root>
    )
  }

  const renderFacts = () => {
    const version = model.kind === 'cloud'
      ? null
      : model.version
        ? t(model.kind === 'server' ? 'devices.serverVersion' : 'devices.appVersion', { version: model.version })
        : t('devices.versionUnknown')
    return <>
      {(method || connection === 'unknown') && <><dt>{t('devices.facts.connection')}</dt><dd>
        {connection === 'sshElsewhere' ? t('devices.via.sshElsewhereHint') : connection === 'cloud' && model.kind === 'server' ? t('devices.via.tunnelHint') : method ?? <Unknown className="w-24" />}
        {sshAddress && <>{metadataSeparator()}{sshAddress} <IconButton size="sm" className="gg-device-copy" aria-label={t('devices.menu.copyAddress')} onClick={() => onCopyAddress(sshAddress)}><Copy size={13} /></IconButton></>}
      </dd></>}
      {version && <><dt>{t('devices.recovery.version')}</dt><dd>{version}</dd></>}
      {lastSeen && !heardNow && <><dt>{t('devices.facts.lastOnline')}</dt><dd>{lastSeen}</dd></>}
      {configurationCount > 1 && <><dt>{t('devices.configurations')}</dt><dd data-testid="settings-device-version-count">{t('devices.configurationCount', { count: configurationCount })}</dd></>}
      {device.capabilities.runs_as_root && <><dt>{t('devices.facts.runsAs')}</dt><dd title={t('devices.runsAsRootHint')} data-testid="settings-device-runs-as-root">{t('devices.runsAsRoot')}</dd></>}
      {model.notices.length > 0 && <><dt>{t('devices.facts.notices')}</dt><dd>{model.notices.map(n => <DeviceNotice key={n.kind} notice={n} named={n === problem} />)}</dd></>}
    </>
  }

  const renderUpdateStatus = () => {
    if (restarting) return <span data-testid="settings-device-restarting">{t('devices.update.restarting')}</span>
    if (update?.state !== 'ready' && update?.state !== 'downloading') return null
    const ready = update.state === 'ready'
    const supervisorReady = ready && update.scope === 'supervisor'
    const version = { version: update.version }
    const busy = typeof update.busy_agents === 'number' && update.busy_agents > 0
    const text = supervisorReady ? t('devices.update.supervisorReady', version)
      : ready ? t(busy ? 'devices.update.readyCount' : 'devices.update.ready', { count: update.busy_agents })
      : t('devices.update.downloading', version)
    return <>
      <span title={supervisorReady ? text : t(ready ? 'devices.update.readyHint' : 'devices.update.downloadingHint', version)}
        data-testid="settings-device-update">{text}</span>
      {restartTarget && onRestartVersionNow && asking === null && ready &&
        <Button size="sm" onClick={askRestart} data-testid="settings-device-update-now">{t('devices.update.updateNow')}</Button>}
    </>
  }

  const renderRestartConfirmation = () => restartTarget && onRestartVersionNow && asking && (
    <div className="mt-[6px] flex flex-wrap items-center gap-2" data-testid="settings-device-update-now-confirm">
      <span className="min-w-0 flex-1 text-[length:var(--font-caption)] text-[var(--muted-fg)]">{t(typeof asking.busyAgents === 'number' ? 'devices.update.updateNowConfirmCount' : 'devices.update.updateNowConfirm', { name: device.label, count: asking.busyAgents ?? undefined })}</span>
      <Button size="sm" disabled={asking.sending} onClick={() => setAsking(null)} data-testid="settings-device-update-now-no">{t('devices.cancel')}</Button>
      <Button size="sm" variant="primary" disabled={asking.busyAgents === null || asking.sending} onClick={() => {
        const sending = { ...asking, sending: true as const }
        setAsking(sending)
        const done = () => setAsking(current => current === sending ? null : current)
        const failed = (error?: unknown) => {
          done()
          toast(t('devices.update.restartFailed', { name: device.label }), 'error', error ? messageForUser(error) : undefined)
        }
        void onRestartVersionNow(restartTarget.version).then(result => result.requested ? done() : failed(), failed)
      }} data-testid="settings-device-update-now-yes">
        {t('devices.update.confirmRestart')}
      </Button>
    </div>
  )

  // The row status says the update failed (or is being retried); here is only what can be done about it.
  const renderUpdateFailure = () => {
    if (failedUpdate === null || retrying || restarting) return null
    if (bootFailed) return restartTarget && onRestartVersionNow && asking === null &&
      <Button size="sm" onClick={askRestart} data-testid="settings-device-match-restart-now">{t('devices.update.updateNow')}</Button>
    return onRetryVersionMatch && <Button size="sm" data-testid="settings-device-match-retry" onClick={() => {
      setRetriedFor(failedUpdate)
      // 一分钟后还报同一次失败(又没成)= 重新给「重试」;心跳 30 秒一次,够它报回「正在下载」。
      const reset = () => setRetriedFor((current) => (current === failedUpdate ? null : current))
      const failed = (error?: unknown) => {
        reset()
        toast(t('devices.loginState.matchFailed'), 'error', error ? messageForUser(error) : undefined)
      }
      void onRetryVersionMatch().then((ok) => (ok ? void setTimeout(reset, 60_000) : failed()), failed)
    }}>{t('devices.loginState.retryUpdate')}</Button>
  }

  function describeUpdateStatus() {
    if (restarting) return t('devices.update.restarting')
    if (!device.is_online) return null
    switch (update?.state) {
      case 'failed': return t(retrying ? 'devices.loginState.matchRetrying' : 'devices.loginState.matchFailed')
      case 'ready': return t('devices.update.ready')
      case 'downloading':
      case 'switching': return t('devices.recovery.updating.status')
      default: return null
    }
  }
  function describeOwnProblem() {
    const updateWaits = !restarting && update?.state === 'ready'
    const linkUp = !ssh || recovery === 'connected' || recovery === 'waitingIdle'
    if (!device.is_online || !linkUp || (reportedStatus && !updateWaits)) return { problem: null, ownProblem: null }
    const problem = bootNotice || replacedBy ? undefined : model.notices.find(notice => notice.kind === 'disk-low' || notice.kind === 'server-too-old')
    if (problem) return { problem, ownProblem: t(NOTICE_TEXT[problem.kind]) }
    return { problem: null, ownProblem: model.notices.some(notice => notice.kind === 'desktop-too-old') ? t('devices.facts.attention') : null }
  }
  function describeAvailability() {
    // Connected over SSH is online, before its heartbeat says so: the word every other row and the filter above use.
    if (device.is_online || ssh) return { availability: 'connected', availabilityText: t('devices.online') }
    return { availability: 'offline', availabilityText: lastSeen ? t('devices.lastSeen', { time: lastSeen }) : t('devices.offline') }
  }
  const renderSummaryStatus = () => {
    const attention = bootNotice !== null || !!replacedBy || ownProblem !== null
    if (ssh && recovery !== 'connected' && !ownProblem) return <DeviceRecoveryStatus deviceId={device.device_id} state={recovery} />
    if (signInPending && !attention && !reportedStatus) return <Unknown className="w-24" />
    const { availability, availabilityText } = describeAvailability()
    const rowStatus = ownProblem ?? reportedStatus ?? signedOutText ?? (attention ? t('devices.facts.attention') : availabilityText)
    return <span role="status" className="gg-recovery-status"
      data-state={attention || signedOutText || failedUpdate ? 'attention' : availability}>
      <i aria-hidden="true" />{rowStatus}
    </span>
  }

  const renderSummary = () => {
    const summaryMeta = method ? [model.system, method] : [model.kind === 'this' ? t('devices.current') : kind, model.system]
    const RowIcon = model.kind === 'phone' ? Smartphone : model.kind === 'server' ? Server : Monitor
    const failed = editing && renameFailed
    const content = <>
      <RowIcon size={18} aria-hidden />
      <span className="gg-device-identity"><strong>{editing
        ? <InlineNameInput name={device.label} label={t('devices.menu.rename')} testId="device-rename-input"
            onCommit={onRename} onFailed={setRenameFailed} onClose={() => { setRenameFailed(''); onEndRename() }} />
        : device.label}</strong>
        {failed ? <small role="alert" title={failed}>{failed}</small>
          : <small data-testid="settings-device-kind">{summaryMeta.filter(Boolean).join(metadataSeparator())}</small>}</span>
      {renderSummaryStatus()}
      <ChevronRight className="gg-device-chevron" size={14} aria-hidden />
    </>
    // The same row while its name is edited, only not a button: a field cannot live inside one.
    return editing ? <div className="gg-device-summary" data-slot="device-rename" data-open={expanded || undefined}>{content}</div>
      : <Button ref={summaryRef} variant="ghost" className="gg-device-summary" aria-expanded={expanded} aria-controls={expanded ? detailsId : undefined}
          onClick={() => onExpand(!expanded)} data-testid="settings-device-summary">{content}</Button>
  }

  const renderDetails = () => (
    <div id={detailsId} className="gg-device-expanded"
      onFocusCapture={event => { focusedDetail.current = event.target }}
      onBlurCapture={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) focusedDetail.current = null
      }}>
      {bootNotice}
      {replacedBy && canRemoveDevice(device) && <ReplacedHint by={replacedBy} onRemove={onRemove} />}
      {ssh ? <DeviceRecoveryPanel key={device.device_id + recovery} deviceId={device.device_id} state={recovery} name={device.label}
        version={model.version} address={sshAddress} progress={upgradePercent} onDone={closeDetails} listFacts={renderFacts()} /> : <>
        {(update || signedOutText) && <div className="gg-device-update">
          {renderUpdateStatus()}
          {renderRestartConfirmation()}
          {renderUpdateFailure()}
          {signedOutText && <span data-testid="settings-device-signed-out">{signedOutText}</span>}
          {signedOutText && onRelogin && <InlineAction onClick={onRelogin} testId="settings-device-relogin">{t('devices.loginState.relogin')}</InlineAction>}
        </div>}
        <dl className="gg-device-facts">{renderFacts()}</dl>
      </>}
      <div className="gg-device-foot">
        <Button variant="ghost" size="sm" data-device-permissions="" data-testid={model.kind === 'this' ? 'settings-device-actions-entry' : 'settings-device-open-actions'} onClick={onOpenActions}>
          {t(model.kind === 'this' ? 'devices.deviceActions.entryTitle' : 'devices.facts.actions')}<ChevronRight size={12} />
        </Button>
        {renderManagementMenu()}
      </div>
    </div>
  )

  return (
    <div role="listitem" id={`settings-device-row-${device.device_id}`} data-testid={AUTOMATION_TEST_IDS.settingsDeviceRow}
      data-device-id={device.device_id} data-kind={model.kind} className="gg-settings-device-row"
      onKeyDown={event => {
        if (expanded && !editing && !menuOpen && event.key === 'Escape' && !event.defaultPrevented && event.currentTarget.contains(event.target as Node)) {
          event.stopPropagation()
          closeDetails()
        }
      }}>
      {renderSummary()}
      {expanded && renderDetails()}
    </div>
  )
}

const NOTICE_TEXT = {
  'desktop-too-old': 'devices.notice.desktopTooOld',
  'server-too-old': 'devices.notice.serverTooOld',
  'disk-low': 'devices.notice.diskLow',
  'rolled-back': 'devices.notice.rolledBack',
} as const

/** What it means, in words: a pointer resting on it is not the only way to read it. `named`: the row already says which. */
function DeviceNotice({ notice, named }: { notice: ServerMachineNotice; named: boolean }) {
  const { t } = useTranslation('settings')
  const values = notice.kind === 'disk-low' ? { free: formatBytes(notice.freeBytes) }
    : notice.kind === 'rolled-back' ? { version: notice.version, restored: notice.restored } : {}
  const hint = t(`${NOTICE_TEXT[notice.kind]}Hint`, values)
  // A rollback's sentence tells all of it.
  return <div data-testid="settings-device-notice">
    {!named && notice.kind !== 'rolled-back' && <div>{t(NOTICE_TEXT[notice.kind])}</div>}
    <div>{hint}</div>
  </div>
}
