import { useState, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import { replica, useReplica } from '../../lib/replica'
import { Unknown } from '../ui/Unknown'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { formatBytes } from '@gugu/core/cloud/serverMachineHealth'
import { Monitor } from '@/lib/icons'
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

const CLASSES: readonly FileStorageClass[] = ['temporary', 'kept']
// The usage page's theme-following chart colors (its .gg-usage container below lends them).
const SWATCH: Record<FileStorageClass, string> = { temporary: 'bg-[var(--warn)]', kept: 'bg-[var(--faint-fg)]' }
const FILL: Record<FileStorageClass, string> = { temporary: 'fill-[var(--warn)]', kept: 'fill-[var(--faint-fg)]' }
const DAY = 86_400_000
type Expiring = FileStorageOverview['expiring'][number]
type SortKey = 'name' | 'group' | 'size' | 'expires'
type StorageSort = { key: SortKey; dir: 1 | -1 }

/**
 * 「文件存储与读取」上半(owner 10-28 批的设计稿 evidence/file-storage-design):一条按类着色的用量条 + 一行数字;
 * 旁边一个次级按钮「从云端删除…」,二次确认里勾要删的类别;即将过期的文件一行一个、列对齐、表头可排序,默认 5 个;
 * 每台机器一行。只算自己上传的,数据是 chat.file_storage_overview_as 一次读回来的。删除只删云端副本(file_storage_mark_as
 * release),和发送时的「临时 / 一直保留」是同一个标记。❌ 环形图、柱状图、每行一个大按钮。
 */
/** What this account keeps in the cloud, by kind, and what expires soon (chat.file_storage_overview_as). */
const fileStorageOverview = replica({
  name: 'fileStorageOverview',
  scope: 'account',
  read: () => readFileStorageOverview(),
  persist: { maxBytes: 2048, maxEntries: 1 },
})

export function FileStorageDashboard() {
  const { t } = useTranslation('settings')
  const reading = useReplica(fileStorageOverview, [])
  const overview = reading.state === 'value' ? reading.value : null
  // 删除那一步的失败;读失败在 reading 里。
  const [actionFailed, setFailed] = useState('')
  const failed = actionFailed || (reading.state === 'error' ? messageForUser(reading.error) : '')
  const [cleaning, setCleaning] = useState(false)
  const [picked, setPicked] = useState<FileStorageClass[]>(['temporary'])
  const [busy, setBusy] = useState(false)
  const [all, setAll] = useState(false)
  const [sort, setSort] = useState<StorageSort>({ key: 'expires', dir: 1 })
  // The ⓘ is the session page's InfoTooltip: its popup lands in the skin layer SessionUiTheme puts at the end of the
  // dashboard, inside the Settings dialog, as the session-page sections' do — not behind the dialog on <body>.
  const { theme } = useTheme()

  const load = () => { setFailed(''); void fileStorageOverview.refresh() }

  if (!overview) return storageLoading(failed, load, t)
  const size = (bytes: number) => formatBytes(Number(bytes))
  const classLabel = (name: FileStorageClass) => t(`fileStorage.dashboard.classes.${name}`)
  const groupName = (chatId: string) => overview.groups.find((group) => group.chat_id === chatId)?.name ?? chatId.slice(0, 8)
  const cleanable = (['temporary'] as const).filter((name) => overview.classes[name].count > 0)
  const chosen = picked.filter((name) => cleanable.includes(name as 'temporary'))
  const chosenBytes = chosen.reduce((sum, name) => sum + Number(overview.classes[name].bytes), 0)
  const clean = () => {
    setBusy(true)
    setFailed('')
    markFileStorage(chosen.map((name) => ({ class: name })), 'release')
      .then(() => { setCleaning(false); load() })
      .catch((cause: unknown) => setFailed(messageForUser(cause)))
      .finally(() => setBusy(false))
  }

  const segments = storageBarSegments(overview)
  // A machine that keeps no project file and no temporary copy has nothing to say here.
  const machines = overview.machines.filter((machine) => Number(machine.files) > 0 || Number(machine.temporary_copy_bytes) > 0)
  return (
        <div className="gg-usage" data-testid="file-storage-dashboard">
      <SessionUiTheme theme={theme} skin>
      <section data-testid="file-storage-usage">
        <div className="flex items-end justify-between gap-4">
          <div className="min-w-0">
            <span className="text-[length:var(--font-heading)] leading-7 font-semibold text-[var(--fg)]" data-testid="file-storage-total">{size(overview.total_bytes)}</span>
            <span className="ml-[6px] text-[length:var(--font-caption)] text-[var(--muted-fg)]">{t('fileStorage.dashboard.total', { count: overview.count })}</span>
          </div>
          <Popover.Root open={cleaning} onOpenChange={(open) => { setCleaning(open); if (open) setPicked(['temporary']) }}>
            <Popover.Trigger disabled={cleanable.length === 0}
              render={<Button variant="secondary" size="sm" data-testid="file-storage-clean">{t('fileStorage.dashboard.clean')}</Button>} />
            <Popover.Portal>
              {/* The settings panel sits at --z-settings; its popups go above it (as AddServerPanel's list). Portaled out of
                  the dashboard, the popup takes .gg-usage itself for the class colors. */}
              <Popover.Positioner side="bottom" align="end" sideOffset={6} className="z-[var(--z-settings-modal)]">
              <Popover.Popup data-testid="file-storage-clean-confirm" className="gg-usage w-[300px] rounded-[var(--radius-surface)] border border-[var(--border-strong)] bg-[var(--card)] p-[14px] text-[var(--fg)] shadow-lift">
                <Popover.Title className="m-0 text-[length:var(--font-body)] font-semibold">{t('fileStorage.dashboard.cleanTitle')}</Popover.Title>
                {cleanable.map((name) => (
                  <label key={name} className="flex items-center gap-2 py-[6px] text-[length:var(--font-body)]">
                    <input type="checkbox" data-testid={`file-storage-clean-${name}`} checked={picked.includes(name)}
                      onChange={(event) => setPicked((current) => event.target.checked ? [...current, name] : current.filter((other) => other !== name))} />
                    <span aria-hidden className={`size-2 rounded-full ${SWATCH[name]}`} />
                    {classLabel(name)}
                    <span className="ml-auto tabular-nums text-[var(--muted-fg)]">{size(overview.classes[name].bytes)}</span>
                  </label>
                ))}
                <Popover.Description className="m-0 text-[length:var(--font-caption)] text-[var(--muted-fg)]">{t('fileStorage.dashboard.cleanNote')}</Popover.Description>
                {failed && <SettingsNote tone="danger">{failed}</SettingsNote>}
                <div className="mt-[10px] flex justify-end gap-2">
                  <Popover.Close render={<Button variant="ghost" size="sm" disabled={busy}>{t('fileStorage.dashboard.cancel')}</Button>} />
                  <Button variant="danger" size="sm" disabled={busy || chosen.length === 0} data-testid="file-storage-clean-go" onClick={clean}>
                    {t('fileStorage.dashboard.confirmClean', { size: size(chosenBytes) })}
                  </Button>
                </div>
              </Popover.Popup>
            </Popover.Positioner></Popover.Portal>
          </Popover.Root>
        </div>
        {/* One bar split by class, widths in proportion to bytes; a 2-unit gap between segments. */}
        <svg viewBox="0 0 1000 10" preserveAspectRatio="none" aria-hidden className="mt-[10px] block h-[10px] w-full overflow-hidden rounded-full bg-[var(--muted)]">
          {segments.map(({ name, x, width }) => (
            <rect key={name} data-testid={`file-storage-bar-${name}`} x={x} y={0} width={width} height={10} className={FILL[name]} />
          ))}
        </svg>
        <div className="mt-[10px] flex flex-wrap gap-5 text-[length:var(--font-caption)] text-[var(--muted-fg)]">
          {CLASSES.map((name) => (
            <span key={name} data-testid={`file-storage-legend-${name}`} className="inline-flex items-center">
              <span aria-hidden className={`mr-[6px] size-2 rounded-full ${SWATCH[name]}`} />
              {classLabel(name)}
              {name === 'kept' && <span className="ml-1 inline-flex"><InfoTooltip label={t('fileStorage.dashboard.keptRuleLabel')} contentClassName="max-w-sm"
                content={overview.expiry ? t('fileStorage.dashboard.keptRule', { size: size(overview.expiry.large_file_bytes), days: Math.round(overview.expiry.idle_seconds / 86400) })
                  : t('fileStorage.dashboard.keptRuleNoExpiry')} /></span>}
              <b className="ml-1 font-medium text-[var(--fg)]">{size(overview.classes[name].bytes)}</b>
              <span> {t('fileStorage.dashboard.files', { count: overview.classes[name].count })}</span>
            </span>
          ))}
        </div>
      </section>

      {expiringFilesSection({
        files: overview.expiring, sort, setSort, all, setAll, size, classLabel, groupName, t,
      })}

      {machines.length > 0 && dashboardSection(t('fileStorage.dashboard.machinesTitle'), t('fileStorage.dashboard.machinesNote'),
        <div className="-mx-3 flex flex-col">
          {machines.map((machine) => (
            // The Devices page's row: icon tile, the machine's name, one caption line.
            <div key={machine.device_id} data-testid="file-storage-machine"
              className="flex items-center gap-3 rounded-[var(--radius-control)] px-3 py-[10px] hover:bg-[var(--hover)]">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-[var(--radius-control)] bg-[var(--muted)] text-[var(--muted-fg)]"><Monitor size={18} /></span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[length:var(--font-body)] font-semibold text-[var(--fg)]">{machine.label}</div>
                <div className="[overflow-wrap:anywhere] text-[length:var(--font-caption)] text-[var(--muted-fg)]">
                  {t(Number(machine.temporary_copy_bytes) > 0 ? 'fileStorage.dashboard.machineHint' : 'fileStorage.dashboard.machineHintNone',
                    { count: Number(machine.files), size: size(machine.bytes), copies: size(machine.temporary_copy_bytes) })}
                </div>
              </div>
              <span className="tabular-nums text-[length:var(--font-body)] text-[var(--muted-fg)]">{size(machine.bytes)}</span>
            </div>
          ))}
        </div>, 'file-storage-machines')}
      </SessionUiTheme>
    </div>
  )
}

function storageLoading(failed: string, load: () => void, t: TFunction<'settings'>) {
  return failed
    ? <SettingsGroup title={t('fileStorage.dashboard.title')}>
        <SettingsRow description={failed} control={<Button variant="secondary" size="sm" onClick={load}>{t('fileStorage.retry')}</Button>} />
      </SettingsGroup>
    // Not read yet: the usage line's own rows (total and button, bar, legend), each a placeholder its height, so the line
    // lands without moving the settings below; the list of expiring files comes only with files.
    : <div aria-busy="true" data-testid="file-storage-loading">
        <div className="flex items-end justify-between gap-4">
          <Unknown className="h-7 w-24" />
          <Unknown className="h-[var(--control-h-sm)] w-28 max-[719px]:h-[var(--control-h-touch)]" />
        </div>
        <Unknown className="mt-[10px] block h-[10px] w-full" />
        {/* One per class, in the legend's own wrapping row: two lines on a phone, as the legend. */}
        <div className="mt-[10px] flex flex-wrap gap-5 text-[length:var(--font-caption)]">
          {CLASSES.map((name) => <Unknown key={name} className="w-36" />)}
        </div>
      </div>
}

function storageBarSegments(overview: FileStorageOverview) {
  const used = CLASSES.filter((name) => Number(overview.classes[name].bytes) > 0)
  const bytesOf = (name: FileStorageClass) => Number(overview.classes[name].bytes)
  const usedBytes = used.reduce((sum, name) => sum + bytesOf(name), 0)
  return used.map((name, index) => {
    const before = used.slice(0, index).reduce((sum, other) => sum + bytesOf(other), 0)
    return { name, x: (before / usedBytes) * 1000 + (index ? 1 : 0), width: Math.max(0, (bytesOf(name) / usedBytes) * 1000 - (index ? 1 : 0) - (index < used.length - 1 ? 1 : 0)) }
  })
}

function dashboardSection(title: string, aside: ReactNode, body: ReactNode, testId: string) {
  return (
    <section data-testid={testId} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className="text-[length:var(--font-body)] font-medium text-[var(--fg)]">{title}</span>
        <span className="text-[length:var(--font-caption)] text-[var(--muted-fg)]">{aside}</span>
      </div>
      {body}
    </section>
  )
}

function sortExpiringFiles(
  files: readonly Expiring[],
  sort: StorageSort,
  classLabel: (name: FileStorageClass) => string,
  groupName: (chatId: string) => string,
) {
  const value = (file: Expiring, key: SortKey): string | number =>
    key === 'name' ? (file.file_name ?? classLabel(file.class)).toLowerCase()
      : key === 'group' ? groupName(file.chat_id).toLowerCase()
        : key === 'size' ? Number(file.bytes) : Date.parse(file.expires_at)
  return [...files].sort((a, b) => {
    const x = value(a, sort.key), y = value(b, sort.key)
    return (x < y ? -1 : x > y ? 1 : 0) * sort.dir
  })
}

function expiringFilesSection({ files, sort, setSort, all, setAll, size, classLabel, groupName, t }: {
  files: readonly Expiring[]
  sort: StorageSort
  setSort: Dispatch<SetStateAction<StorageSort>>
  all: boolean
  setAll: Dispatch<SetStateAction<boolean>>
  size: (bytes: number) => string
  classLabel: (name: FileStorageClass) => string
  groupName: (chatId: string) => string
  t: TFunction<'settings'>
}) {
  const days = (iso: string) => Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / DAY))
  const sorted = sortExpiringFiles(files, sort, classLabel, groupName)
  const shown = all ? sorted : sorted.slice(0, 5)
  const header = (key: SortKey, numeric = false) => (
    <th scope="col" className={numeric ? 'text-right' : 'text-left'} aria-sort={sort.key === key ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
      <Button variant="ghost" size="sm" data-testid={`file-storage-sort-${key}`} className="min-h-0 px-0 text-[length:var(--font-caption)] font-medium hover:text-[var(--fg)]"
        onClick={() => setSort((current) => ({ key, dir: current.key === key ? (-current.dir as 1 | -1) : 1 }))}>
        {t(`fileStorage.dashboard.columns.${key}`)}{sort.key === key ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}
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
              <td className="text-right tabular-nums">{size(file.bytes)}</td>
              <td className={left <= 2 ? 'text-right tabular-nums text-[var(--warn-fg)]' : 'text-right tabular-nums'}>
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
