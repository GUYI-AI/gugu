import { PhoneBottomSheetHeader } from '@/mobile/PhoneBottomSheetHeader'
import { useContext, useId, useState, type ReactNode } from 'react'
import { replica, retryOf, useReplica } from '../../lib/replica'
import { SurfaceShownContext } from '../../lib/retainedSurface'
import { resourceUsage, type ResourceItem } from '../../lib/usage/resources'
import { useResourcePricing } from '../../lib/usage/useResourcePricing'
import { resourceOfferLabel } from '../../lib/usage/resourceOffer'
import { usageBytes } from '../usage/format'
import { Unknown } from '../ui/Unknown'
import { useTranslation } from 'react-i18next'
import { formatBytes } from '@gugu/core/cloud/serverMachineHealth'
import { Info, Monitor } from '@/lib/icons'
import { useMobileShell } from '@/hooks/useMobileShell'
import { IconButton } from '../ui/IconButton'
import { Sheet } from '../ui/Sheet'
import { FileMark } from '@gugu/session-ui/file-mark'
import { messageForUser } from '@/lib/userFacingError'
import { markFileStorage, readFileStorageOverview, type FileStorageClass, type FileStorageOverview } from '../../lib/fileStorage'
import { Button } from '../ui/Button'
import { Popover } from '../ui/Popover'
import { InfoTooltip } from '@renderer/lib/ui/info-tooltip'
import { useTheme } from '@/store/theme'
import { SessionUiTheme } from '../sessionpage/SessionUiTheme'
import { SettingsGroup, SettingsNote, SettingsRow } from './SettingsPrimitives'
import '../usage/usage.css'
import '../usage/creation-capacity.css'
import { AwaitingNetwork } from '@/components/connection/LinkDown'
import { ReadFailed } from '@/components/ui/ReadFailed'

const CLASSES: readonly FileStorageClass[] = ['temporary', 'kept']
// The usage page's theme-following chart colors (its .gg-usage container below lends them).
const SWATCH: Record<FileStorageClass, string> = { temporary: 'bg-[var(--warn)]', kept: 'bg-[var(--faint-fg)]' }
const FILL: Record<FileStorageClass, string> = { temporary: 'fill-[var(--warn)]', kept: 'fill-[var(--faint-fg)]' }
const DAY = 86_400_000
type Expiring = FileStorageOverview['expiring'][number]
type SortKey = 'name' | 'group' | 'size' | 'expires'
type StorageSort = { key: SortKey; dir: 1 | -1 }

// The overview owns the counts and class breakdown. A separate personal quota, when supplied,
// includes reservations. Only temporary copies can be released from this page.
const fileStorageOverview = replica({
  name: 'fileStorageOverview',
  scope: 'account',
  read: () => readFileStorageOverview(),
  // Another device can remove a file. Refresh visible counts on the same cadence as resourceUsage.
  refreshEvery: 60_000,
  persist: { maxBytes: 2048, maxEntries: 1 },
})

const size = (bytes: number) => formatBytes(Number(bytes))

function reloadStorage() {
  void fileStorageOverview.refresh()
  void resourceUsage.refresh(null)
}

export function FileStorageDashboard() {
  const { t } = useTranslation('settings')
  const shown = useContext(SurfaceShownContext)
  const reading = useReplica(fileStorageOverview, [], { read: shown })
  const overview = reading.state === 'value' ? reading.value : null
  const failed = reading.state === 'error' ? messageForUser(reading.error) : ''
  const [all, setAll] = useState(false)
  const [sort, setSort] = useState<StorageSort>({ key: 'expires', dir: 1 })
  // SessionUiTheme puts InfoTooltip above --z-settings inside the dialog, as in AddServerPanel.
  // The portaled popup uses .gg-usage itself for the file class colors.
  const { theme } = useTheme()

  if (!overview) return failed
    ? <SettingsGroup title={t('fileStorage.dashboard.title')}>
        <SettingsRow description={<ReadFailed kind="block" message={failed} onRetry={reloadStorage} />} />
      </SettingsGroup>
    // Not read yet: the usage line's own rows (total and button, bar, legend), each a placeholder its height, so the line
    // lands without moving the settings below; the list of expiring files comes only with files.
    : <AwaitingNetwork><div aria-busy="true" data-testid="file-storage-loading">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <Unknown className="h-7 w-24" />
          <Unknown className="h-[var(--control-h-sm)] w-28 max-[719px]:h-[var(--control-h-touch)]" />
        </div>
        <Unknown className="mt-[10px] block h-[10px] w-full" />
        <div className="mt-[10px] flex flex-wrap gap-5 text-[length:var(--font-caption)]">
          {CLASSES.map((name) => <Unknown key={name} className="w-36" />)}
        </div>
      </div></AwaitingNetwork>
  const classLabel = (name: FileStorageClass) => t(`fileStorage.dashboard.classes.${name}`)
  const groupName = (chatId: string) => overview.groups.find((group) => group.chat_id === chatId)?.name ?? chatId.slice(0, 8)
  // A machine that keeps no file has nothing to say here.
  const machines = overview.machines.filter((machine) => Number(machine.files) > 0)
  return (
    <div className="gg-usage" data-testid="file-storage-dashboard">
      <SessionUiTheme theme={theme} skin>
        <StorageMeter overview={overview} />
        {renderExpiringFiles(overview.expiring)}

        {machines.length > 0 && dashboardSection(t('fileStorage.dashboard.machinesTitle'), t('fileStorage.dashboard.machinesNote'),
          <div className="-mx-3 flex flex-col">
            {machines.map((machine) => (
              <div key={machine.device_id} data-testid="file-storage-machine"
                className="flex items-center gap-3 rounded-[var(--radius-control)] px-3 py-[10px] hover:bg-[var(--hover)]">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-[var(--radius-control)] bg-[var(--muted)] text-[var(--muted-fg)]"><Monitor size={18} /></span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[length:var(--font-body)] font-semibold text-[var(--fg)]">{machine.label}</div>
                  <div className="[overflow-wrap:anywhere] text-[length:var(--font-caption)] text-[var(--muted-fg)]">
                    {t('fileStorage.dashboard.machineHint', { count: Number(machine.files), size: size(machine.bytes) })}
                  </div>
                </div>
                <span className="tabular-nums text-[length:var(--font-body)] text-[var(--muted-fg)]">{size(machine.bytes)}</span>
              </div>
            ))}
          </div>, 'file-storage-machines')}
      </SessionUiTheme>
    </div>
  )

  function renderExpiringFiles(files: readonly Expiring[]) {
    const { key, dir } = sort
    const value = (file: Expiring): string | number =>
      key === 'name' ? (file.file_name ?? classLabel(file.class)).toLowerCase()
        : key === 'group' ? groupName(file.chat_id).toLowerCase()
          : key === 'size' ? Number(file.bytes) : Date.parse(file.expires_at)
    const sorted = [...files].sort((a, b) => {
      const x = value(a), y = value(b)
      return (x < y ? -1 : x > y ? 1 : 0) * dir
    })
    const days = (iso: string) => Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / DAY))
    const shown = all ? sorted : sorted.slice(0, 5)
    const header = (column: SortKey, numeric = false) => (
      <th scope="col" className={numeric ? 'text-right' : 'text-left'} aria-sort={key === column ? (dir === 1 ? 'ascending' : 'descending') : undefined}>
        <Button variant="ghost" size="sm" data-testid={`file-storage-sort-${column}`} className="min-h-0 px-0 text-[length:var(--font-caption)] font-medium hover:text-[var(--fg)]"
          onClick={() => setSort((current) => ({ key: column, dir: current.key === column && current.dir === 1 ? -1 : 1 }))}>
          {t(`fileStorage.dashboard.columns.${column}`)}{key === column ? (dir === 1 ? ' ↑' : ' ↓') : ''}
        </Button>
      </th>
    )
    return files.length > 0 && dashboardSection(t('fileStorage.dashboard.soonTitle'), null, <>
      <table className="gg-file-table w-full table-fixed border-collapse text-[length:var(--font-body)]" data-testid="file-storage-files">
        <colgroup><col /><col className="w-[120px]" /><col className="w-[84px]" /><col className="w-[104px]" /></colgroup>
        <thead className="text-[length:var(--font-caption)] text-[var(--muted-fg)]">
          <tr className="[&>th]:border-b [&>th]:border-[var(--border-color)] [&>th]:px-2 [&>th]:pb-[6px]">
            {header('name')}{header('group')}{header('size', true)}{header('expires', true)}
          </tr>
        </thead>
        <tbody>
          {shown.map((file, index) => {
            const left = days(file.expires_at)
            return (
              <tr key={`${file.item_id ?? file.chat_id}-${file.expires_at}-${index}`} data-testid="file-storage-file"
                className="hover:bg-[var(--hover)] [&>td]:truncate [&>td]:border-b [&>td]:border-[var(--border-color)] [&>td]:px-2 [&>td]:py-[7px]">
                <td data-field="name"><span className="flex min-w-0 items-center gap-2 text-[var(--fg)]">
                  <FileMark name={file.file_name ?? ''} size={16} className="shrink-0" />
                  <span className="truncate">{file.file_name ?? classLabel(file.class)}</span>
                </span></td>
                <td data-field="group" className="text-[var(--muted-fg)]">{groupName(file.chat_id)}</td>
                <td data-field="size" className="text-right tabular-nums">{size(file.bytes)}</td>
                <td data-field="expires" className={left <= 2 ? 'text-right tabular-nums text-[var(--warn-fg)]' : 'text-right tabular-nums'}>
                  {left === 0 ? t('fileStorage.dashboard.today') : t('fileStorage.dashboard.daysLeft', { count: left })}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {files.length > 5 && (
        <Button variant="ghost" size="sm" data-testid="file-storage-show-all" onClick={() => setAll((current) => !current)}
          className="-ml-3 self-start text-[var(--fg)]">
          {all ? t('fileStorage.dashboard.showLess') : t('fileStorage.dashboard.showAll', { count: files.length })}
        </Button>
      )}
    </>, 'file-storage-expiring')
  }
}

function StorageMeter({ overview }: { overview: FileStorageOverview }) {
  const { t } = useTranslation('settings')
  const mobile = useMobileShell()
  const [rulesOpen, setRulesOpen] = useState(false)
  const rulesTitleId = useId()
  // This dashboard breaks down one account's files. Never compare its bytes to a shared pool.
  const shown = useContext(SurfaceShownContext)
  const quota = useReplica(resourceUsage, shown ? [null, 'personal', true, ['storage_bytes']] : null)
  const storage = quota.state === 'value' && !quota.error ? quota.value.items.find((row) => row.key === 'storage_bytes') : undefined

  const rulesLabel = t('fileStorage.dashboard.keptRuleLabel')
  const rules = overview.expiry ? t('fileStorage.dashboard.keptRule', { size: size(overview.expiry.large_file_bytes), days: Math.round(overview.expiry.idle_seconds / 86400) })
    : t('fileStorage.dashboard.keptRuleNoExpiry')
  const closeRules = () => setRulesOpen(false)
  const total = storage ? storage.used + storage.reserved : Number(overview.total_bytes)
  const limit = storage?.limit
  // Without a positive denominator the file mix would always paint a full bar.
  const segments = limit != null && limit > 0 ? storageBarSegments(overview, total, limit) : null
  return (
    <>
      <section className="gg-phone-file-meter" data-testid="file-storage-usage">
        <div className="gg-phone-file-summary flex flex-wrap items-end justify-between gap-4">
          <div className="gg-phone-file-totals min-w-0">
            <span className="gg-phone-file-label">{t('fileStorage.dashboard.title')}</span>
            <span className="text-[length:var(--font-heading)] leading-7 font-semibold text-[var(--fg)]" data-testid="file-storage-total">
              {usageBytes(total)}
              {limit !== undefined && <span className={mobile ? undefined : 'text-[length:var(--font-caption)] font-normal text-[var(--muted-fg)]'}> / {limit === null ? t('usage.resources.unlimited') : usageBytes(limit)}</span>}
            </span>
            <span className="gg-phone-file-count ml-[6px] text-[length:var(--font-caption)] text-[var(--muted-fg)]">{t('fileStorage.dashboard.total', { count: overview.count })}</span>
          </div>
          <StorageCleanup temporary={overview.classes.temporary} />
        </div>
        {/* The two file classes share the occupied part, leaving unused capacity visible. */}
        {segments && <svg viewBox="0 0 1000 10" preserveAspectRatio="none" aria-hidden className="gg-phone-file-bar mt-[10px] block h-[10px] w-full overflow-hidden rounded-full bg-[var(--muted)]">
          {segments.map(({ name, x, width }) => (
            <rect key={name} data-testid={`file-storage-bar-${name}`} x={x} y={0} width={width} height={10} className={FILL[name]} />
          ))}
        </svg>}
        <div className="gg-phone-file-legend mt-[10px] flex flex-wrap gap-5 text-[length:var(--font-caption)] text-[var(--muted-fg)]">
          {CLASSES.map((name) => (
            <span key={name} data-testid={`file-storage-legend-${name}`} className="inline-flex items-center">
              <span aria-hidden className={`mr-[6px] size-2 rounded-full ${SWATCH[name]}`} />
              <span className="gg-phone-file-class-name">{t(`fileStorage.dashboard.classes.${name}`)}</span>
              {name === 'kept' && <span className="gg-phone-file-rules-trigger ml-1 inline-flex">{mobile
                ? <IconButton size="sm" className="gg-phone-settings-info-button" aria-label={rulesLabel} data-testid="file-storage-rules-open" onClick={() => setRulesOpen(true)}><Info /></IconButton>
                : <InfoTooltip label={rulesLabel} contentClassName="max-w-sm" content={rules} />}</span>}
              <span className="gg-phone-file-facts">
                <b className="ml-1 font-medium text-[var(--fg)]">{size(overview.classes[name].bytes)}</b>
                <span className="ml-1">{t('fileStorage.dashboard.files', { count: overview.classes[name].count })}</span>
              </span>
            </span>
          ))}
        </div>
        {quota.state !== 'unknown' && quota.error && <ReadFailed kind="block" message={t('usage.unread')} onRetry={retryOf(quota)} />}
        <StorageNotice storage={storage} total={total} mobile={mobile} />
      </section>

      {mobile && <Sheet open={rulesOpen} onClose={closeRules} mobileFitContent mobileViewportRoot dimNested focusFrame testId="file-storage-rules-sheet" titleId={rulesTitleId}>
        <PhoneBottomSheetHeader title={rulesLabel} titleId={rulesTitleId} onClose={closeRules} closeButtonProps={{ 'data-testid': 'file-storage-rules-close' }} />
        <div className="gg-phone-settings-info-body">
          <p>{rules}</p>
        </div>
      </Sheet>}
    </>
  )
}

function StorageNotice({ storage, total, mobile }: { storage: ResourceItem | undefined; total: number; mobile: boolean }) {
  const { t } = useTranslation('settings')
  const pricing = useResourcePricing()
  const limit = storage?.limit
  const full = storage && limit != null && !storage.observe_only && total >= limit
  const note = full
    ? <>{total > limit ? t('usage.resources.storageOver', { amount: usageBytes(total - limit) }) : t('usage.resources.storageReached')}
      {pricing ? <>{t('usage.resources.storageOr')}<a className="gg-creation-action" href={pricing} target="_blank" rel="noreferrer">
        {t('capacity.team', { ns: 'messaging', label: resourceOfferLabel() })}</a>{t('capacity.end', { ns: 'messaging' })}</> : t('usage.resources.storageRetry')}</>
    : storage?.warning ? t('usage.resources.storageNear') : null
  if (!note) return null
  // The phone grid already supplies --spacing-sm between its legend and row 7.
  const placement = mobile ? 'row-start-7 !mt-[calc(var(--spacing-md)-var(--spacing-sm))]' : '!mt-[var(--spacing-md)]'
  return <SettingsNote role="status" className={`gg-creation-limit col-span-full ${placement}`} data-near={!full || undefined}>{note}</SettingsNote>
}

function StorageCleanup({ temporary }: { temporary: FileStorageOverview['classes']['temporary'] }) {
  const { t } = useTranslation('settings')
  const [failed, setFailed] = useState('')
  const [cleaning, setCleaning] = useState(false)
  const [picked, setPicked] = useState(true)
  const [busy, setBusy] = useState(false)
  const canClean = temporary.count > 0
  const chosen = canClean && picked
  const clean = () => {
    setBusy(true)
    setFailed('')
    markFileStorage(chosen ? [{ class: 'temporary' }] : [], 'release')
      .then(() => { setCleaning(false); reloadStorage() })
      .catch((cause: unknown) => setFailed(messageForUser(cause)))
      .finally(() => setBusy(false))
  }

  return (
    <Popover.Root open={cleaning} onOpenChange={(open) => { setCleaning(open); if (open) setPicked(true) }}>
      <Popover.Trigger disabled={!canClean}
        render={<Button variant="secondary" size="sm" data-testid="file-storage-clean">{t('fileStorage.dashboard.clean')}</Button>} />
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="end" sideOffset={6} className="z-[var(--z-settings-modal)]">
          <Popover.Popup data-testid="file-storage-clean-confirm" className="gg-usage w-[300px] rounded-[var(--radius-surface)] border border-[var(--border-strong)] bg-[var(--card)] p-[14px] text-[var(--fg)] shadow-lift">
            <Popover.Title className="m-0 text-[length:var(--font-body)] font-semibold">{t('fileStorage.dashboard.cleanTitle')}</Popover.Title>
            {canClean && <label className="flex items-center gap-2 py-[6px] text-[length:var(--font-body)]">
              <input type="checkbox" data-testid="file-storage-clean-temporary" checked={picked}
                onChange={(event) => setPicked(event.target.checked)} />
              <span aria-hidden className={`size-2 rounded-full ${SWATCH.temporary}`} />
              {t('fileStorage.dashboard.classes.temporary')}
              <span className="ml-auto tabular-nums text-[var(--muted-fg)]">{size(temporary.bytes)}</span>
            </label>}
            <Popover.Description className="m-0 text-[length:var(--font-caption)] text-[var(--muted-fg)]">{t('fileStorage.dashboard.cleanNote')}</Popover.Description>
            {failed && <SettingsNote tone="danger">{failed}</SettingsNote>}
            <div className="mt-[10px] flex justify-end gap-2">
              <Popover.Close render={<Button variant="ghost" size="sm" disabled={busy}>{t('fileStorage.dashboard.cancel')}</Button>} />
              <Button variant="danger" size="sm" disabled={busy || !chosen} data-testid="file-storage-clean-go" onClick={clean}>
                {t('fileStorage.dashboard.confirmClean', { size: size(chosen ? temporary.bytes : 0) })}
              </Button>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}

function storageBarSegments(overview: FileStorageOverview, stored: number, limit: number) {
  const used = CLASSES.filter((name) => Number(overview.classes[name].bytes) > 0)
  const bytesOf = (name: FileStorageClass) => Number(overview.classes[name].bytes)
  const usedBytes = used.reduce((sum, name) => sum + bytesOf(name), 0)
  const width = 1000 * Math.min(1, stored / limit)
  return used.map((name, index) => {
    const before = used.slice(0, index).reduce((sum, other) => sum + bytesOf(other), 0)
    return { name, x: (before / usedBytes) * width + (index ? 1 : 0), width: Math.max(0, (bytesOf(name) / usedBytes) * width - (index ? 1 : 0) - (index < used.length - 1 ? 1 : 0)) }
  })
}

function dashboardSection(title: string, aside: ReactNode, body: ReactNode, testId: string) {
  return <section data-testid={testId} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className="text-[length:var(--font-body)] font-medium text-[var(--fg)]">{title}</span>
        <span className="text-[length:var(--font-caption)] text-[var(--muted-fg)]">{aside}</span>
      </div>
      {body}
    </section>
}
