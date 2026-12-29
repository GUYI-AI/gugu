import { MachineConnectionEmpty } from '@/components/connection/MachineConnectionNotice'
import { Fragment, useLayoutEffect, useRef, useState, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, ChevronRight } from '@/lib/icons'
import { messageForUser } from '@/lib/userFacingError'
import { notify } from '@/lib/notices'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { Button } from '@/components/ui/Button'
import { AskSheet, AskText } from '@/components/ui/Ask'
import { Switch } from '@/components/ui/Switch'
import { SearchInput } from '@renderer/lib/ui/search-input'
import { MarketShellSlot } from '@renderer/features/apps/panel/market-rail'
import { scrollingAncestor } from '@gugu/session-ui/react/growing-list'
import type { InstalledItem, InstalledSection } from './installed-item'

/** The page scroller the list sits in (the Apps page's own): how far down the list is, is how far down it is. */

function ItemTile({ item, selected, managing, onSelect }: {
  item: InstalledItem; selected: boolean; managing: boolean; onSelect: () => void
}) {
  const { t } = useTranslation('main')
  const entry = useRef<HTMLButtonElement>(null)
  const updateHadFocus = useRef(false)
  useLayoutEffect(() => {
    const button = entry.current
    if (!item.update && !item.busy && updateHadFocus.current && button && button.ownerDocument.activeElement === button.ownerDocument.body) {
      button.focus({ preventScroll: true })
    }
    if (!item.update && !item.busy) updateHadFocus.current = false
  }, [item.update, item.busy])
  return (
    // The Market's row (desktop-market-list.tsx MarketRow): the same geometry, type and hover, the switch inside it.
    <li className="gg-row mk-market-row">
      <button type="button" ref={entry} data-installed-id={item.id} className="mk-market-open" disabled={(!item.updateVersion && item.busy) || (!managing && !item.open)}
        aria-pressed={managing ? selected : undefined} onClick={managing ? onSelect : item.open}>
        <span className="gg-installed-icon">
          {item.icon(36)}
        </span>
        <span className="mk-market-copy">
          <span className="truncate font-semibold" title={item.name}>{item.name}</span>
          {!!item.version && <span className="mk-market-sub truncate">
            {item.updateVersion ? `v${item.version} → v${item.updateVersion}` : item.version}
          </span>}
          {item.updateError && <span className="gg-installed-error">{item.updateError}</span>}
        </span>
        {managing && <span className="gg-installed-selection" data-selected={selected || undefined} aria-hidden>{selected && <Check size={12} />}</span>}
      </button>
      {!managing && (
        <div className="gg-installed-actions">
          {item.busy && !item.busyLabel && <LoadingIndicator size="inline" />}
          {item.openHere && !item.busyLabel && <Button size="sm" variant="secondary" aria-disabled={item.busy || undefined}
            onClick={() => {
              if (item.busy) return
              void item.openHere?.().catch((error: unknown) => notify({ tier: 'error', title: messageForUser(error) }))
            }}>
            {t('installedManager.openHere')}
          </Button>}
          {(item.update || item.busyLabel) && <Button size="sm" variant="secondary" aria-disabled={item.busy || undefined}
            onFocus={() => { updateHadFocus.current = true }} onBlur={() => { updateHadFocus.current = false }}
            onClick={() => {
              if (item.busy) return
              void Promise.resolve(item.update?.()).catch((error: unknown) => notify({ tier: 'error', title: messageForUser(error) }))
            }}>
            {item.busyLabel ?? (item.updateError ? t('staleRead.retry', { ns: 'common' }) : item.updateLabel ?? t('installedManager.update'))}
          </Button>}
          {item.setEnabled && (
            <Switch checked={item.enabled === true} aria-label={item.name} disabled={item.busy}
              onCheckedChange={(value) => { void item.setEnabled?.(value) }} />
          )}
        </div>
      )}
    </li>
  )
}

/**
 * A group drawn as a foldable heading (every group of the Skills page, owner msg:2eed1d6f, msg:bdfed5e1): one flat row —
 * fold arrow, `title`, how many rows, `aside` on the right; folded until opened or a search matches in it. `lead`:
 * a caption once above it (the first of a run of such groups). `keep`: drawn with no rows too, first (its `aside` adds
 * the first). ❌ A box per group (owner msg:7a8551fa).
 */
export type InstalledGroupHead = { title: string; lead?: string; aside?: ReactNode; keep?: boolean; countLabel?: (count: number) => string }
/** A plain heading's words when they are not its group key: a folder's group is keyed by its path, headed by its name. */
export type InstalledGroupLabel = { text: string; title: string }
export type InstalledItemsState = {
  loading?: boolean; error?: boolean
  /** Groups drawn as foldable headings, by `group`; any other group keeps its plain heading. */
  groupHeads?: ReadonlyMap<string, InstalledGroupHead>
  groupLabels?: ReadonlyMap<string, InstalledGroupLabel>
}

/** Rows under their `group` headings, in first-seen order; rows without one form a single headless run. */
function groupsOf(items: readonly InstalledItem[], kept: readonly string[]): [string | undefined, InstalledItem[]][] {
  const groups = new Map<string | undefined, InstalledItem[]>(kept.map((group) => [group, []]))
  for (const item of items) groups.set(item.group, [...(groups.get(item.group) ?? []), item])
  return [...groups]
}

export function InstalledItems({ items, groupHeads, groupLabels, loading, error, offline, offlineReason, onRetry, section, remoteLabel, itemsRef, scroll, focusId, query, setQuery, unfolded, setUnfolded, searchLabel: searchLabelOverride }: InstalledItemsState & {
  items: readonly InstalledItem[]
  offline?: boolean
  offlineReason?: string
  onRetry?: () => Promise<boolean | void>
  section: InstalledSection
  remoteLabel?: string
  itemsRef?: RefObject<HTMLDivElement | null>
  /** How far down the list was when it was left; restored once the items are there. */
  scroll?: number
  focusId?: string
  query: string
  setQuery: (query: string) => void
  /** The foldable groups drawn open, held by the page: a skill opened in place takes this list down until Back. */
  unfolded: ReadonlySet<string>
  setUnfolded: Dispatch<SetStateAction<ReadonlySet<string>>>
  /** The search box names what it searches when it is not "installed on this device". */
  searchLabel?: string
}) {
  const { t } = useTranslation('main')
  const [managing, setManaging] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const busyRef = useRef(false)
  const q = query.trim().toLocaleLowerCase()
  const shown = items.filter(({ name, searchText }) => name.toLocaleLowerCase().includes(q) || !!searchText?.toLocaleLowerCase().includes(q))
  const groups = groupsOf(shown, query.trim() ? [] : [...groupHeads ?? []].filter(([, head]) => head.keep).map(([group]) => group))
  const restored = useRef(false)
  useLayoutEffect(() => {
    const page = scrollingAncestor(itemsRef?.current ?? null)
    if (restored.current || loading || shown.length === 0 || !page) return
    restored.current = true
    if (scroll) page.scrollTop = scroll
    if (focusId) itemsRef?.current?.querySelector<HTMLButtonElement>(`[data-installed-id="${CSS.escape(focusId)}"]`)?.focus({ preventScroll: true })
  }, [scroll, focusId, loading, shown.length, itemsRef])
  const picked = shown.filter(({ id }) => selected.has(id))
  const updateable = picked.filter((item) => item.update && !item.busy)
  const removable = picked.filter((item) => item.remove && !item.busy)
  const allSelected = shown.length > 0 && picked.length === shown.length
  const phrase = t(`installedManager.names.${section}`)
  const searchLabel = searchLabelOverride ?? (remoteLabel ? t('installedManager.searchRemote', { device: remoteLabel, section: phrase })
    : t('installedManager.searchLocal', { section: phrase }))

  const toggle = (id: string) => setSelected((current) => {
    const next = new Set(current)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })

  async function batch(action: 'update' | 'remove', targets: readonly InstalledItem[]) {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setConfirming(false)
    const completed: string[] = []
    try {
      for (const item of targets) {
        try {
          if (await item[action]?.() !== false) completed.push(item.id)
        } catch { /* Preserve the selection for operations that need another try. */ }
      }
      setSelected((current) => new Set([...current].filter((id) => !completed.includes(id))))
      if (completed.length < targets.length) {
        notify({ tier: 'error', title: t('installedManager.batchFailed', { count: targets.length - completed.length }) })
      }
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  // A kept group is not the device's, so what the device's reading comes to (loading, failed, away) is said under it.
  const kept = groups.filter(([group]) => group !== undefined && groupHeads?.get(group)?.keep)
  const drawGroup = ([group, rows]: (typeof groups)[number]) => {
    const head = group === undefined ? undefined : groupHeads?.get(group)
    const open = !head || !!query.trim() || unfolded.has(group!)
    return <Fragment key={group ?? ''}>
      {head ? (<>
        {head.lead && <h4 className="gg-installed-group">{head.lead}</h4>}
        <div className="gg-installed-fold">
          <button type="button" className="gg-installed-fold-toggle" aria-expanded={open} onClick={() => setUnfolded((current) => {
            const next = new Set(current)
            if (!next.delete(group!)) next.add(group!)
            return next
          })}>
            <ChevronRight size={14} className="gg-installed-fold-arrow" aria-hidden />
            <span className="gg-installed-fold-title">{head.title}</span>
            <span className="gg-installed-fold-count">{head.countLabel?.(rows.length) ?? t('installedManager.groupCount', { count: rows.length })}</span>
          </button>
          {head.aside}
        </div>
      </>) : group && <h4 className="gg-installed-group" title={groupLabels?.get(group)?.title}>{groupLabels?.get(group)?.text ?? group}</h4>}
      {open && <ul className="mk-market-list">
        {rows.map((item) => <ItemTile key={item.id} item={item} managing={managing}
          selected={selected.has(item.id)} onSelect={() => toggle(item.id)} />)}
      </ul>}
    </Fragment>
  }

  return (
    <section className="gg-installed-inventory">
      {/* The page's own search box and the list's tools: the shell's places, so they sit where every section has them. */}
      <MarketShellSlot slot="search">
        <SearchInput type="search" value={query} onChange={(event) => setQuery(event.target.value)} containerClassName="w-full min-w-0"
          placeholder={searchLabel} aria-label={searchLabel} disabled={(offline && items.length === 0) || busy || managing} />
      </MarketShellSlot>
      <MarketShellSlot slot="tools">
        {managing ? (
          <Button size="sm" variant="primary" disabled={busy} onClick={() => { setSelected(new Set()); setManaging(false) }}>
            {t('installedManager.done')}
          </Button>
        ) : (
          <Button size="sm" variant="secondary" disabled={!items.some(item => item.remove || item.update)}
            onClick={() => { setQuery(''); setManaging(true) }}>{t('installedManager.manage')}</Button>
        )}
      </MarketShellSlot>
      {/* Selecting several: the bar stands above the list, so the places above keep what they hold. */}
      {managing && (
        <div className="gg-installed-bar" data-testid="installed-bulk-bar">
          <span role="status">{t('installedManager.selected', { count: picked.length })}</span>
          <Button size="sm" variant="ghost" disabled={busy || shown.length === 0}
            onClick={() => setSelected(allSelected ? new Set() : new Set(shown.map(({ id }) => id)))}>
            {t(allSelected ? 'installedManager.clearSelection' : 'installedManager.selectAll')}
          </Button>
          <div className="gg-installed-tools">
            <Button size="sm" variant="secondary" disabled={busy || updateable.length === 0}
              onClick={() => { void batch('update', updateable) }}>{t('installedManager.update')}</Button>
            <Button size="sm" variant="secondary" className="gg-installed-danger" disabled={busy || removable.length === 0}
              onClick={() => setConfirming(true)}>{t('installedManager.remove')}</Button>
          </div>
        </div>
      )}
      <div ref={itemsRef}>
        {kept.map(drawGroup)}
        {loading && <div className="gg-installed-empty"><LoadingIndicator size="inline" /></div>}
        {!offline && error && <p className="gg-installed-empty">{t('installedManager.readFailed')}</p>}
        {offline && onRetry ? <MachineConnectionEmpty reason={offlineReason ?? t('installedManager.offline')} onRetry={onRetry} />
          : groups.length === 0 && !loading && !error ? <p className="gg-installed-empty">{t(query.trim() ? 'installedManager.noResults' : 'installedManager.empty', { section: phrase })}</p>
          : groups.filter((one) => !kept.includes(one)).map(drawGroup)}
      </div>
      {confirming && <AskSheet title={t('installedManager.removeTitle', { section: phrase })}
        zIndex="var(--z-settings-modal)" onClose={() => setConfirming(false)}
        actions={<>
          <Button onClick={() => setConfirming(false)}>{t('installedManager.cancel')}</Button>
          <Button variant="danger" disabled={busy || removable.length === 0} onClick={() => { void batch('remove', removable) }}>
            {t('installedManager.confirmRemove')}
          </Button>
        </>}>
        <AskText>{section === 'apps' ? t('installedManager.removeAppsDescription', { count: removable.length })
          : t('installedManager.removeDescription', { count: removable.length, section: phrase, device: remoteLabel ?? t('installedManager.thisComputer') })}</AskText>
      </AskSheet>}
    </section>
  )
}
