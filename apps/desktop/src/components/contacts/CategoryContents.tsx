import type { ReactNode } from 'react'
import type { ContactGroupChat, ContactUser } from '@gugu/core/shared/types/contacts'
import { useContactsStore } from '@/store/contactsContext'
import { useChatStore } from '@/store/chatContext'
import { SectionLabel } from '../ui/SectionLabel'
import { ContactsGrid } from './ContactsGrid'
import { ContactsSectionState } from './ContactsSectionState'
import type { ContactsSection } from './contactsSections'
import { ct } from './contactsPanelStyles'

export function CategoryContents({ section, person, chat, mobile = false }: {
  section: ContactsSection
  person: (row: ContactUser) => ReactNode
  chat: (row: ContactGroupChat) => ReactNode
  mobile?: boolean
}) {
  const { contactsStatus, groupChatsStatus, refreshContacts } = useContactsStore()
  const { refreshChats } = useChatStore('refreshChats')
  const block = (label: string, rows: ReactNode[]) => rows.length > 0 && <>
    <SectionLabel className="!mt-4">{ct('sectionPane.counted', { label, count: rows.length })}</SectionLabel>
    {mobile ? rows : <ContactsGrid>{rows}</ContactsGrid>}
  </>
  return <>
    {block(ct('common.person'), section.people.map(person))}
    {block(ct('common.groups'), section.groups.map(chat))}
    <ContactsSectionState status={contactsStatus} isEmpty={false} failed={ct('panel.contactsUnread')} onRetry={refreshContacts} />
    <ContactsSectionState status={groupChatsStatus} isEmpty={section.count === 0} emptyLabel={ct('categories.empty')}
      failed={ct('panel.groupsUnread')} onRetry={refreshChats} />
  </>
}
