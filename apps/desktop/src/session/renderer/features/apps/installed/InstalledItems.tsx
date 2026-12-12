import { MachineConnectionEmpty } from '@/components/connection/MachineConnectionNotice'
import { Fragment, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { AlignJustify, ArrowUp, Check, ChevronRight, LayoutGrid, X } from '@/lib/icons'
import { messageForUser } from '@/lib/userFacingError'
import { notify } from '@/lib/notices'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { Sheet } from '@/components/ui/Sheet'
import { Switch } from '@/components/ui/Switch'
import { SearchInput } from '@renderer/lib/ui/search-input'
import { MarketShellSlot } from '@renderer/features/apps/panel/market-rail'
import { scrollingAncestor } from '@renderer/features/apps/panel/use-fit-in-scroller'
import type { InstalledItem, InstalledSection } from './installed-item'

export type InventoryView = 'grid' | 'list'

/** The page scroller the list sits in (the Apps page's own): how far down the list is, is how far down it is. */

function ItemTile({ item, layout, selected, managing, onSelect }: {
  item: InstalledItem; layout: InventoryView; selected: boolean; managing: boolean; onSelect: () => void
}) {
  const { t } = useTranslation('main')
  const grid = layout === 'grid'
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
    <div className="gg-installed-item" data-grid={grid || undefined} data-managing={managing || undefined}>
      <Button ref={entry} data-installed-id={item.id} className="gg-installed-entry" variant="ghost" disabled={(!item.updateVersion && item.busy) || (!managing && !item.open)}
        aria-pressed={managing ? selected : undefined} onClick={managing ? onSelect : item.open}>
        <span className="gg-installed-icon">
          {item.icon(grid ? 62 : 36)}
          {grid && managing ? (
            <span className="gg-installed-selection" data-selected={selected || undefined} aria-hidden>{selected && <Check size={12} />}</span>
          ) : grid && item.update && !item.updateVersion ? (
            <span className="gg-installed-update-indicator" aria-label={t('installedManager.updateAvailable')}><ArrowUp size={12} /></span>
          ) : null}
        </span>
        <span className="gg-installed-item-text">
          <span className="gg-installed-item-name" title={item.name}>{item.name}</span>
          {(!grid || item.updateVersion) && !!item.version && <span className="gg-installed-version">
            {item.updateVersion ? `v${item.version} → v${item.updateVersion}` : item.version}
          </span>}
          {item.updateError && <span className="gg-installed-error">{item.updateError}</span>}
        </span>
        {!grid && managing && <span className="gg-installed-selection" data-selected={selected || undefined} aria-hidden>{selected && <Check size={12} />}</span>}
      </Button>
      {!managing && (!grid || item.updateVersion || item.busyLabel) && (
        <div className="gg-installed-actions">
          {item.busy && !item.busyLabel && <LoadingIndicator size="inline" />}
          {(item.update || item.busyLabel) && <Button size="sm" variant="secondary" aria-disabled={item.busy || undefined}
            onFocus={() => { updateHadFocus.current = true }} onBlur={() => { updateHadFocus.current = false }}
            onClick={() => {
              if (item.busy) return
              void Promise.resolve(item.update?.()).catch((error: unknown) => notify({ tier: 'error', title: messageForUser(error) }))
            }}>
            {item.busyLabel ?? (item.updateError ? t('staleRead.retry', { ns: 'common' }) : t('installedManager.update'))}
          </Button>}
          {!grid && item.setEnabled && (
            <Switch checked={item.enabled === true} aria-label={item.name} disabled={item.busy}
              onCheckedChange={(value) => { void item.setEnabled?.(value) }} />
          )}
        </div>
      )}
    </div>
  )
}

/**
 * A group drawn as a foldable heading (the Skills page's Imported sources, owner msg:2eed1d6f): one flat row — fold arrow,
 * `title`, how many rows, `aside` on the right; folded until opened or a search matches in it. `lead`:
 * a caption once above it (the first of a run of such groups). ❌ A box per group (owner msg:7a8551fa).
 */
export type InstalledGroupHead = { title: string; lead?: string; aside?: ReactNode }
/** A plain heading's words when they are not its group key: a folder's group is keyed by its path, headed by its name. */
export type InstalledGroupLabel = { text: string; title: string }
export type InstalledItemsState = {
  loading?: boolean; error?: boolean
  /** Groups drawn as foldable headings, by `group`; any other group keeps its plain heading. */
  groupHeads?: ReadonlyMap<string, InstalledGroupHead>
  groupLabels?: ReadonlyMap<string, InstalledGroupLabel>
}

/** Rows under their `group` headings, in first-seen order; rows without one form a single headless run. */
function groupsOf(items: readonly InstalledItem[]): [string | undefined, InstalledItem[]][] {
  const groups = new Map<string | undefined, InstalledItem[]>()
  for (const item of items) groups.set(item.group, [...(groups.get(item.group) ?? []), item])
  return [...groups]
}

export function InstalledItems({ items, groupHeads, groupLabels, loading, error, offline, offlineReason, onRetry, section, layout, setLayout, remoteLabel, itemsRef, scroll, focusId, query, setQuery, searchLabel: searchLabelOverride }: InstalledItemsState & {
  items: readonly InstalledItem[]
  offline?: boolean
  offlineReason?: string
  onRetry?: () => Promise<boolean | void>
  section: InstalledSection
  layout: InventoryView
  setLayout: (next: InventoryView) => void
  remoteLabel?: string
  itemsRef?: RefObject<HTMLDivElement | null>
  /** How far down the list was when it was left; restored once the items are there. */
  scroll?: number
  focusId?: string
  query: string
  setQuery: (query: string) => void
  /** The search box names what it searches when it is not "installed on this device". */
  searchLabel?: string
}) {
  const { t } = useTranslation('main')
  const [managing, setManaging] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set())
  const busyRef = useRef(false)
  const shown = items.filter(({ name }) => name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  const restored = useRef(false)
  useLayoutEffect(() => {
    const page = scrollingAncestor(itemsRef?.current ?? null)
    if (restored.current || shown.length === 0 || !page) return
    restored.current = true
    if (scroll) page.scrollTop = scroll
    if (focusId) itemsRef?.current?.querySelector<HTMLButtonElement>(`[data-installed-id="${CSS.escape(focusId)}"]`)?.focus({ preventScroll: true })
  }, [scroll, focusId, shown.length, itemsRef])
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

  return (
    <section className="gg-installed-inventory">
      {/* The page's own search box and the list's tools: the shell's places, so they sit where every section has them. */}
      <MarketShellSlot slot="search">
        <SearchInput type="search" value={query} onChange={(event) => setQuery(event.target.value)} containerClassName="w-full min-w-0"
          placeholder={searchLabel} aria-label={searchLabel} disabled={offline || busy || managing} />
      </MarketShellSlot>
      <MarketShellSlot slot="tools">
        {managing ? (
          <Button size="sm" variant="primary" disabled={busy} onClick={() => { setSelected(new Set()); setManaging(false) }}>
            {t('installedManager.done')}
          </Button>
        ) : (
          <Button size="sm" variant="secondary" disabled={offline || !items.some(item => item.remove || item.update)}
            onClick={() => { setQuery(''); setManaging(true) }}>{t('installedManager.manage')}</Button>
        )}
        <div className="gg-installed-toggle">
          <IconButton aria-label={t('installedManager.grid')} aria-pressed={layout === 'grid'} onClick={() => setLayout('grid')}><LayoutGrid size={16} /></IconButton>
          <IconButton aria-label={t('installedManager.list')} aria-pressed={layout === 'list'} onClick={() => setLayout('list')}><AlignJustify size={16} /></IconButton>
        </div>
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
        {loading && <div className="gg-installed-empty"><LoadingIndicator size="inline" /></div>}
        {!offline && error && <p className="gg-installed-empty">{t('installedManager.readFailed')}</p>}
        {offline && onRetry ? <MachineConnectionEmpty reason={offlineReason ?? t('installedManager.offline')} onRetry={onRetry} />
          : shown.length === 0 && !loading && !error ? <p className="gg-installed-empty">{t(query.trim() ? 'installedManager.noResults' : 'installedManager.empty', { section: phrase })}</p>
          : groupsOf(shown).map(([group, rows]) => {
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
                    <span className="gg-installed-fold-count">{t('installedManager.groupCount', { count: rows.length })}</span>
                  </button>
                  {head.aside}
                </div>
              </>) : group && <h4 className="gg-installed-group" title={groupLabels?.get(group)?.title}>{groupLabels?.get(group)?.text ?? group}</h4>}
              {open && <div className={layout === 'grid' ? 'gg-installed-grid' : 'gg-installed-list'}>
                {rows.map((item) => <ItemTile key={item.id} item={item} layout={layout} managing={managing}
                  selected={selected.has(item.id)} onSelect={() => toggle(item.id)} />)}
              </div>}
            </Fragment>
          })}
      </div>
      {confirming && <Sheet ariaLabel={t('installedManager.removeTitle', { section: phrase })}
        dimNested zIndex="var(--z-settings-modal)" onClose={() => setConfirming(false)}>
        <div className="gg-installed-confirm">
          <div className="gg-installed-bar">
            <h3>{t('installedManager.removeTitle', { section: phrase })}</h3>
            <IconButton aria-label={t('dialog.close', { ns: 'common' })} onClick={() => setConfirming(false)}><X size={16} /></IconButton>
          </div>
          <p>{t('installedManager.removeDescription', { count: removable.length, section: phrase, device: remoteLabel ?? t('installedManager.thisComputer') })}</p>
          <div className="gg-installed-tools">
            <Button size="sm" variant="secondary" onClick={() => setConfirming(false)}>{t('installedManager.cancel')}</Button>
            <Button size="sm" variant="danger" disabled={busy || removable.length === 0} onClick={() => { void batch('remove', removable) }}>
              {t('installedManager.confirmRemove')}
            </Button>
          </div>
        </div>
      </Sheet>}
    </section>
  )
}
