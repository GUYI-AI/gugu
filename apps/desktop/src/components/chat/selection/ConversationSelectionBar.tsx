import { useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ListChecks, MoreHorizontal, Plus, X } from '@/lib/icons'
import { Button } from '../../ui/Button'
import { DropdownMenu, DropdownMenuGroup, DropdownMenuSeparator, Menu, MenuItem, menuRowIconClassName, menuRowLabelClassName, menuRowTrailingClassName } from '../../ui/Menu'
import type { ConversationSelection } from './useConversationSelection'
import { useUiPortalContainer } from '@gugu/session-ui/react/primitives'
import { menuTableIcon } from '../../menuTablePresentation'
import type { GroupAgentRow } from '../chatList/groupAgentRows'
import { BatchModelMenu } from './BatchModelMenu'
import { ModelChangeReview } from './ModelChangeReview'
import { partialCount } from './batchActions'
import { useBatchConversationActions, type BatchConversationActions } from './useBatchConversationActions'
import './conversation-selection.css'

type BarAction = { id: string; label: string; icon: ReactNode; count?: number; disabled: boolean; run?: () => void }

/** Both menus, the sidebar shortcuts and the phone grid share these labels, counts and commands. */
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
  return <BatchModelMenu key={batch.actions.models.map(agent => agent.id).join(',')} agents={batch.actions.models} review={batch} disabled={action.disabled} trigger={button} />
}

export function ConversationSelectionHeader({ selection }: { selection: ConversationSelection }) {
  const { t } = useTranslation('messaging')
  const count = selection.selected.length
  const toggleLabel = t(selection.allSelected ? 'chatList.clearSelection' : 'chatList.selectAll')
  const counter = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const slot = counter.current!
    const label = slot.firstElementChild!
    const fit = () => slot.toggleAttribute('data-compact', label.getBoundingClientRect().width > slot.clientWidth)
    const observer = new ResizeObserver(fit)
    observer.observe(slot)
    observer.observe(label)
    fit()
    return () => observer.disconnect()
  }, [])
  return (
    <div className="gg-batch-heading window-no-drag-region" data-testid="conversation-selection-header">
      <span ref={counter} className="gg-batch-selected" role="status" aria-label={t('chatList.desktopSelectedCount', { count })}>
        <span>{t('chatList.desktopSelectedCount', { count })}</span><b>{count}</b>
      </span>
      <Button variant="ghost" size="sm" aria-label={toggleLabel} title={toggleLabel} onClick={selection.allSelected ? selection.clearSelection : selection.selectAll}>
        <span>{toggleLabel}</span><ListChecks size={15} aria-hidden />
      </Button>
      <Button variant="ghost" size="sm" aria-label={t('common.cancel')} title={t('common.cancel')} onClick={selection.exit}>
        <span>{t('common.cancel')}</span><X size={15} aria-hidden />
      </Button>
    </div>
  )
}

// Keep the two shortcuts measurable when they move into More. The labels, font and counts all change their width.
function useFittingActions(primaryCount: number) {
  const bar = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(2)
  useLayoutEffect(() => {
    const row = bar.current!
    const shortcuts = Array.from(row.querySelectorAll('.gg-batch-shortcut'))
    const more = row.lastElementChild!
    const fit = () => {
      let room = row.clientWidth - more.getBoundingClientRect().width
      const overflow = shortcuts.findIndex(item => (room -= item.getBoundingClientRect().width) < 0)
      setVisible(overflow < 0 ? shortcuts.length : overflow)
    }
    const observer = new ResizeObserver(fit)
    for (const item of [row, ...shortcuts, more]) observer.observe(item)
    fit()
    return () => observer.disconnect()
  }, [primaryCount])
  return { bar, visible }
}

function ActionItems({ batch, actions }: { batch: BatchConversationActions; actions: BarAction[] }) {
  const { t } = useTranslation('messaging')
  const item = (action: BarAction) => action.id === 'model'
    ? <BatchModelMenu key={batch.actions.models.map(agent => agent.id).join(',')} agents={batch.actions.models} review={batch} disabled={false} submenu
        trigger={<>
          <span className={menuRowIconClassName}>{action.icon}</span>
          <span className={menuRowLabelClassName}>{action.label}</span>
          {action.count && <span className={menuRowTrailingClassName}>{action.count}</span>}
        </>} />
    : <MenuItem key={action.id} icon={action.icon} data-testid={`conversation-batch-menu-${action.id}`} mark={action.count} onClick={action.run}>
        {action.label}
      </MenuItem>
  if (!batch.agentOnly) return actions.map(item)
  const forAgent = (action: BarAction) => action.id === 'archive' || action.id === 'model'
  const agents = actions.filter(forAgent)
  const chats = actions.filter(action => !forAgent(action))
  return <>
    {chats.length > 0 && <DropdownMenuGroup label={t('chatList.dmActions')}>{chats.map(item)}</DropdownMenuGroup>}
    {agents.length > 0 && chats.length > 0 && <DropdownMenuSeparator />}
    {agents.map(item)}
  </>
}

/** The current selection is the only target of a batch action. Right-clicking outside it offers a choice first. */
export function ConversationSelectionBar({ selection, groupAgents }: {
  selection: ConversationSelection
  groupAgents?: ReadonlyMap<string, GroupAgentRow>
}) {
  const { t } = useTranslation('messaging')
  const batch = useBatchConversationActions(selection.selected, groupAgents)
  const actions = useBarActions(batch, 15)
  const applicable = actions.filter(action => !action.disabled)
  const primary = batch.agentOnly ? ['model'] : [batch.actions.models.length ? 'model' : 'read', 'pin']
  const { bar, visible } = useFittingActions(primary.length)
  const more = applicable.filter(action => !primary.slice(0, visible).includes(action.id))
  const label = t('chatList.desktopSelectedCount', { count: batch.selected })
  const menu = selection.menu
  return (
    <>
      <div className="gg-batch-foot window-no-drag-region" data-conversation-selection-bar="">
        <div ref={bar} className="gg-batch-actions" role="toolbar" aria-label={label} data-testid="conversation-batch-bar">
          {primary.map((id, i) => {
            const action = actions.find(item => item.id === id)!
            return (
              <div key={i} className="gg-batch-shortcut" inert={i >= visible}>
                <ActionButton action={action} batch={batch} button={
                  <Button variant="ghost" size="sm" data-testid={`conversation-batch-${id}`} disabled={action.disabled} onClick={action.run}>
                    {id === 'model' && batch.agentOnly && action.icon}
                    {action.label}{action.count && <span className="gg-batch-applies">({action.count})</span>}
                    {id === 'model' && <ChevronDown size={12} aria-hidden />}
                  </Button>
                } />
              </div>
            )
          })}
          <DropdownMenu.Root modal={false}>
            <DropdownMenu.Trigger disabled={!more.length} render={
              <Button variant="ghost" size="sm" data-testid="conversation-batch-more" aria-label={t('message.actions.more')}>
                <span>{t('message.actions.more')}</span><MoreHorizontal size={16} aria-hidden />
              </Button>
            } />
            <DropdownMenu.Content side="top" align="end" aria-label={label}>
              <ActionItems batch={batch} actions={more} />
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        </div>
      </div>
      {batch.change && <ModelChangeReview change={batch.change} scope={batch.scope}
        available={batch.actions.models} onClose={() => batch.setChange(null)} />}
      {menu && <Menu x={menu.x} y={menu.y} onClose={selection.closeMenu} ariaLabel={label}>
        {selection.has(menu.id) ? <ActionItems batch={batch} actions={applicable} /> : <>
          <MenuItem icon={<Plus size={15} />} data-testid="conversation-batch-add" onClick={() => selection.toggle(menu.id)}>{t('chatList.addToSelection')}</MenuItem>
          <MenuItem icon={<ListChecks size={15} />} data-testid="conversation-batch-only" onClick={() => selection.enter(menu.id)}>{t('chatList.selectOnly')}</MenuItem>
        </>}
      </Menu>}
    </>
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
