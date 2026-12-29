import { useState, type ReactNode } from 'react'
import { CategoryPicker } from './CategoryPicker'
import { useTranslation } from 'react-i18next'
import { Archive, Tag, Users } from '@/lib/icons'
import { AUTOMATION_TEST_IDS } from '../../lib/automationDom'
import { Button } from '../ui/Button'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { confirmOwnedAgentsArchive, shortNameList, type AgentArchiveOptions } from '../../lib/archiveOwnedAgent'
import { isOwnedAgent } from '../../lib/ownedAgentConversation'
import { displayName } from '../../lib/contactsListSort'
import { messageForUser } from '../../lib/userFacingError'
import { useToast } from '../toastContext'

/**
 * @@@4322-selection-dock — the selection bar (shuxue 12-17: the actions go to the bottom of the content area, ❌ the list column's foot):
 * it floats at the bottom centre of the right pane, as Agent history's bulk bar does, and holds the count and the batch
 * actions. Archive takes my agents among the selection (isOwnedAgent, the single archive's rule); with none of them
 * selected it is off. Archived agents leave the selection; failed ones and people stay, named with the reason.
 * It wraps the content pane it floats over; outside selection mode only that pane is drawn.
 */
export function ContactsSelectionBar({ open, children, contacts, selectedIds, members, canInvite, ownerId, archive, onSelectionChange, onCreateGroupFromSelection }: {
  open: boolean
  children: ReactNode
  contacts: readonly ContactUser[]
  selectedIds: ReadonlySet<string>
  members: string[]
  canInvite: boolean
  ownerId: string | undefined
  archive: (id: string, options: AgentArchiveOptions) => Promise<void>
  onSelectionChange: (left: Set<string>) => void
  onCreateGroupFromSelection: () => void
}) {
  const { t } = useTranslation('contacts')
  const { toast } = useToast()
  const [choosing, setChoosing] = useState(false)
  const canGroup = members.length > 0 && members.length === selectedIds.size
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
          className="pointer-events-auto flex max-w-full min-h-11 flex-wrap items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-[var(--popover)] pr-1.5 pl-4 text-[length:var(--font-body)] text-[var(--text-secondary)] shadow-[var(--shadow-lift)]">
          <span className="pr-2 tabular-nums">{t('panel.selectedCount', { count: selectedIds.size })}</span>
          <Button variant="secondary" size="md" data-testid={AUTOMATION_TEST_IDS.contactsArchiveSelection} disabled={agents.length === 0} onClick={() => void archiveSelected()}><Archive size={14} />{t('panel.archiveSelected')}</Button>
          {canGroup && <Button size="md" data-testid="category-add-selected" onClick={() => setChoosing(true)}><Tag size={14} />{t('categories.add')}</Button>}
          <Button variant="primary" size="md" data-testid={AUTOMATION_TEST_IDS.contactsCreateGroupFromSelection} disabled={!canInvite || selectedIds.size === 0} onClick={onCreateGroupFromSelection}><Users size={14} />{t('panel.createGroupWithSelected')}</Button>
        </div>
      </div> : null}
      {open && choosing && canGroup && <CategoryPicker members={members} onClose={() => setChoosing(false)} onSaved={() => onSelectionChange(new Set())} />}
    </div>
  )
}
