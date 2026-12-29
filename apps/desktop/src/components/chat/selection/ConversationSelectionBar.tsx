import { useLayoutEffect, useRef, type ReactElement, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { ChevronDown, X } from '@/lib/icons'
import { Button } from '../../ui/Button'
import { IconButton } from '../../ui/IconButton'
import { useUiPortalContainer } from '@gugu/session-ui/react/primitives'
import { menuTableIcon } from '../../menuTablePresentation'
import type { GroupAgentRow } from '../chatList/groupAgentRows'
import { BatchModelMenu } from './BatchModelMenu'
import { partialCount } from './batchActions'
import { useBatchConversationActions, type BatchConversationActions } from './useBatchConversationActions'
import './selection-bar.css'
import './conversation-selection.css'

type BarAction = { id: string; label: string; icon: ReactNode; count?: number; disabled: boolean; run?: () => void }

/** The bar's buttons in the draft's order; each is off when nothing selected takes it. */
function useBarActions(batch: BatchConversationActions, iconSize: number): BarAction[] {
  const { t } = useTranslation('messaging')
  const { actions, selected } = batch
  const icon = (name: Parameters<typeof menuTableIcon>[0]) => { const Icon = menuTableIcon(name); return <Icon size={iconSize} aria-hidden="true" /> }
  const count = (applies: number) => partialCount(applies, selected)
  return [
    { id: 'read', label: t(actions.read.mark === 'read' ? 'chatList.markRead' : 'chatList.markUnread'), icon: icon(actions.read.mark),
      count: count(actions.read.ids.length), disabled: actions.read.ids.length === 0, run: batch.toggleRead },
    { id: 'pin', label: t(actions.pin.pinned ? 'chatList.pin' : 'chatList.unpin'), icon: icon(actions.pin.pinned ? 'pin' : 'unpin'),
      count: count(actions.pin.ids.length), disabled: actions.pin.ids.length === 0, run: batch.togglePin },
    { id: 'notifications', label: t(actions.notifications.muted ? 'chatList.disableNotifications' : 'chatList.enableNotifications'), icon: icon('bell'),
      count: count(actions.notifications.ids.length), disabled: actions.notifications.ids.length === 0, run: batch.toggleNotifications },
    { id: 'hide', label: t('chatList.hide'), icon: icon('hide'),
      count: count(actions.hide.length), disabled: actions.hide.length === 0, run: batch.hide },
    { id: 'model', label: t('chatList.switchModel'), icon: icon('model'),
      count: count(actions.models.length), disabled: actions.models.length === 0 },
    { id: 'archive', label: t('chatList.archiveAgents'), icon: icon('archive'),
      count: count(actions.archive.length), disabled: actions.archive.length === 0, run: batch.archive },
  ]
}

const badge = (count: number | undefined) => count === undefined ? null : <span className="gg-batch-count">{count}</span>

/** The model button opens its menu; every other button runs. */
function ActionButton({ action, batch, button }: { action: BarAction; batch: BatchConversationActions; button: ReactElement }) {
  if (action.id !== 'model') return button
  return <BatchModelMenu key={batch.actions.models.map(agent => agent.id).join(',')} otherGroups={batch.otherGroups} agents={batch.actions.models} disabled={action.disabled} trigger={button} />
}

const COMPOSERS = '[data-slot="composer"], [data-chat-composer], [data-chat-composer-host], [data-testid="prompt-editor"]'
const holdsComposer = (node: Node) => node instanceof Element && (node.matches(COMPOSERS) || node.querySelector(COMPOSERS) !== null)

/** Where the desktop bar floats: centred over the pane right of the list, just above the composer there. */
function useBarPlacement(listRef: RefObject<HTMLElement | null>) {
  const frameRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    let composers: HTMLElement[] = []
    const update = () => {
      const frame = frameRef.current
      if (!frame) return
      const left = listRef.current?.getBoundingClientRect().right ?? 0
      const tops = composers.map((element) => element.getBoundingClientRect())
        .filter((rect) => rect.height > 0 && rect.left >= left - 1)
        .map((rect) => rect.top)
      frame.style.left = `${Math.round(left)}px`
      frame.style.bottom = `${tops.length ? Math.round(window.innerHeight - Math.min(...tops)) + 8 : 24}px`
    }
    // One read per frame.
    let pending = 0
    const schedule = () => { pending ||= requestAnimationFrame(() => { pending = 0; update() }) }
    const resizes = new ResizeObserver(schedule)
    const find = () => {
      composers = [...document.querySelectorAll<HTMLElement>(COMPOSERS)]
      for (const composer of composers) resizes.observe(composer)
      schedule()
    }
    resizes.observe(document.body)
    if (listRef.current) resizes.observe(listRef.current)
    window.addEventListener('resize', schedule)
    // The pane under the bar changes with what is open. ❌ A query per change: a streaming reply changes the DOM all the time.
    const mutations = new MutationObserver((records) => {
      if (records.some((record) => [...record.addedNodes, ...record.removedNodes].some(holdsComposer))) find()
    })
    mutations.observe(document.body, { childList: true, subtree: true })
    find()
    update()
    return () => { cancelAnimationFrame(pending); resizes.disconnect(); mutations.disconnect(); window.removeEventListener('resize', schedule) }
  }, [listRef])
  return frameRef
}

/** The desktop bar: the count, 全选, the actions and ✕, floating above the composer. */
export function ConversationSelectionBar({ selectedIds, groupAgents, listRef, onSelectAll, onExit }: {
  selectedIds: readonly string[]
  groupAgents?: ReadonlyMap<string, GroupAgentRow>
  listRef: RefObject<HTMLElement | null>
  onSelectAll: () => void
  onExit: () => void
}) {
  const { t } = useTranslation('messaging')
  const batch = useBatchConversationActions(selectedIds, groupAgents)
  const actions = useBarActions(batch, 14)
  const frameRef = useBarPlacement(listRef)
  const container = useUiPortalContainer()
  return createPortal(
    <div ref={frameRef} className="gg-batch-bar-frame">
      <div role="toolbar" aria-label={t('chatList.selectedCount', { count: batch.selected })} className="gg-selection-bar gg-batch-bar" data-testid="conversation-batch-bar" data-conversation-selection-bar="">
        <span className="gg-batch-selected">{t('chatList.selectedCount', { count: batch.selected })}</span>
        <Button variant="ghost" size="md" onClick={onSelectAll}>{t('chatList.selectAll')}</Button>
        <span className="gg-selection-divider" aria-hidden="true" />
        {actions.map((action) => (
          <ActionButton key={action.id} action={action} batch={batch} button={
            <Button variant="ghost" size="md" className="gg-batch-action" data-testid={`conversation-batch-${action.id}`} disabled={action.disabled} onClick={action.run}>
              {action.icon}{action.label}{action.id === 'model' ? <ChevronDown size={12} aria-hidden="true" /> : null}
              {badge(action.count)}
            </Button>
          } />
        ))}
        <span className="gg-selection-divider" aria-hidden="true" />
        <IconButton size="md" aria-label={t('chatList.exitSelection')} title={t('chatList.exitSelection')} onClick={onExit}><X /></IconButton>
      </div>
    </div>,
    container ?? document.body,
  )
}

/** The phone's actions: six in a grid where the tab bar was. */
export function PhoneConversationSelectionActions({ selectedIds }: { selectedIds: readonly string[] }) {
  const { t } = useTranslation('messaging')
  const batch = useBatchConversationActions(selectedIds)
  const actions = useBarActions(batch, 20)
  const container = useUiPortalContainer()
  return createPortal(
    <div role="toolbar" aria-label={t('chatList.selectedCount', { count: batch.selected })} className="gg-batch-grid" data-testid="conversation-batch-bar" data-conversation-selection-bar="">
      {actions.map((action) => (
        <ActionButton key={action.id} action={action} batch={batch} button={
          <Button variant="ghost" className="gg-batch-cell" data-testid={`conversation-batch-${action.id}`} disabled={action.disabled} onClick={action.run}>
            <span className="gg-batch-cell-icon">{action.icon}{badge(action.count)}</span>
            <span>{action.label}</span>
          </Button>
        } />
      ))}
    </div>,
    container ?? document.body,
  )
}
