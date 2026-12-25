import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Archive, ListChecks, Users } from '@/lib/icons'
import { AUTOMATION_TEST_IDS } from '../../lib/automationDom'
import { Button } from '../ui/Button'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { confirmOwnedAgentsArchive, shortNameList, type AgentArchiveOptions } from '../../lib/archiveOwnedAgent'
import { isOwnedAgent } from '../../lib/ownedAgentConversation'
import { displayName } from '../../lib/contactsListSort'
import { messageForUser } from '../../lib/userFacingError'
import { useToast } from '../toastContext'

/**
 * @@@4322-selection-dock — the phone contacts list's foot (the desktop's count and batch actions are ContactsSelectionBar,
 * below). In selection mode it holds the count and Create group; otherwise the summary and the selection entry. Selection
 * mode stacks the two in **two rows** so the dock never grows while ticking: side by side, whether it wraps depends on
 * count width + action width against the container, so at some widths `已选 9 个` fits and `已选 10 个` does not.
 */
export function ContactsListDock({ selectionMode, selectedCount, summaryLabel, canEnterSelectionMode, onEnterSelectionMode, onCreateGroupFromSelection }: {
  selectionMode: boolean
  selectedCount: number
  summaryLabel: string
  canEnterSelectionMode: boolean
  onEnterSelectionMode: () => void
  onCreateGroupFromSelection: () => void
}) {
  const { t } = useTranslation('contacts')
  const label = 'truncate text-[length:var(--font-title)]'
  return (
    <div
      className={`flex shrink-0 gap-2 border-t border-[var(--border-color)] text-[var(--text-secondary)] ${selectionMode ? 'flex-col items-stretch' : 'flex-row items-center'}`}
      style={{ padding: 'var(--spacing-sm) var(--spacing-md)' }}
    >
      {selectionMode ? (
        <>
          <span className={label}>{t('panel.selectedCount', { count: selectedCount })}</span>
          <Button variant="primary" size="lg" className="w-full" data-testid={AUTOMATION_TEST_IDS.contactsCreateGroupFromSelection} disabled={selectedCount === 0} onClick={onCreateGroupFromSelection}><Users size={16} />{t('panel.createGroupWithSelected')}</Button>
        </>
      ) : (
        <>
          <span className={`min-w-0 flex-1 ${label}`}>{summaryLabel}</span>
          {canEnterSelectionMode ? <Button variant="ghost" size="lg" className="shrink-0" data-testid={AUTOMATION_TEST_IDS.contactsSelectModeButton} onClick={onEnterSelectionMode}><ListChecks size={16} />{t('panel.selectMode')}</Button> : null}
        </>
      )}
    </div>
  )
}

/**
 * The desktop selection bar (shuxue 12-17: the actions go to the bottom of the content area, ❌ the list column's foot):
 * it floats at the bottom centre of the right pane, as Agent history's bulk bar does, and holds the count and the batch
 * actions. Archive takes my agents among the selection (isOwnedAgent, the single archive's rule); with none of them
 * selected it is off. Archived agents leave the selection; failed ones and people stay, named with the reason.
 * It wraps the content pane it floats over; outside selection mode only that pane is drawn.
 */
export function ContactsSelectionBar({ open, children, contacts, selectedIds, ownerId, archive, onSelectionChange, onCreateGroupFromSelection }: {
  open: boolean
  children: ReactNode
  contacts: readonly ContactUser[]
  selectedIds: ReadonlySet<string>
  ownerId: string | undefined
  archive: (id: string, options: AgentArchiveOptions) => Promise<void>
  onSelectionChange: (left: Set<string>) => void
  onCreateGroupFromSelection: () => void
}) {
  const { t } = useTranslation('contacts')
  const { toast } = useToast()
  const agents = contacts.filter((contact) => selectedIds.has(contact.id) && isOwnedAgent(contact, ownerId))
  const archiveSelected = async () => {
    try {
      const result = await confirmOwnedAgentsArchive(agents.map((agent) => ({ id: agent.id, name: displayName(agent) })), archive)
      if (!result) return
      const left = new Set(selectedIds)
      for (const agent of result.archived) left.delete(agent.id)
      onSelectionChange(left)
      if (result.failed.length === 0) return toast(t('toast.archivedAgents', { count: result.archived.length }), 'success')
      toast(t('toast.archiveAgentsPartial', { archived: result.archived.length, count: agents.length }), 'error',
        shortNameList(result.failed.map(({ agent, error }) => `· ${agent.name}: ${messageForUser(error)}`)).join('\n'))
    } catch (error) {
      toast(t('toast.deleteAgentFailed'), 'error', messageForUser(error))
    }
  }
  return (
    <div className="relative flex min-w-0 flex-1">
      {children}
      {open ? <div className="pointer-events-none absolute inset-x-0 bottom-6 z-10 flex justify-center">
        <div role="toolbar" aria-label={t('panel.selectedCount', { count: selectedIds.size })} data-contacts-selection-bar=""
          className="pointer-events-auto flex h-11 items-center gap-2 whitespace-nowrap rounded-xl bg-[var(--popover)] pr-1.5 pl-4 text-[length:var(--font-body)] text-[var(--text-secondary)] shadow-[var(--shadow-lift)]">
          <span className="pr-2 tabular-nums">{t('panel.selectedCount', { count: selectedIds.size })}</span>
          <Button variant="secondary" size="md" data-testid={AUTOMATION_TEST_IDS.contactsArchiveSelection} disabled={agents.length === 0} onClick={() => void archiveSelected()}><Archive size={14} />{t('panel.archiveSelected')}</Button>
          <Button variant="primary" size="md" data-testid={AUTOMATION_TEST_IDS.contactsCreateGroupFromSelection} disabled={selectedIds.size === 0} onClick={onCreateGroupFromSelection}><Users size={14} />{t('panel.createGroupWithSelected')}</Button>
        </div>
      </div> : null}
    </div>
  )
}
