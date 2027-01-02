import { useState, type ReactNode } from 'react'
import { groupDisplayName } from '@gugu/core/shared/ui/chatModels'
import { contactCategories, saveCategories } from '@/lib/contactCategories'
import { chatKey, personKey, type ContactCategory, type CategoryEdit } from '@/lib/contactGrouping'
import { displayName } from '@/lib/contactsListSort'
import { Plus } from '@/lib/icons'
import { useReplica, valueOf } from '@/lib/replica'
import { messageForUser } from '@/lib/userFacingError'
import { useContactsStore } from '@/store/contactsContext'
import { Avatar } from '../Avatar'
import { AskSheet, AskText } from '../ui/Ask'
import { Button } from '../ui/Button'
import { ListRow } from '../ui/ListRow'
import { RefreshFailed } from '../ui/RefreshFailed'
import { SearchField } from '../ui/SearchField'
import { SectionLabel } from '../ui/SectionLabel'
import { CategoryName } from './CategoryName'
import { useAuth } from '@/store/auth'
import { ownedAgents, peopleContacts } from './contactSelectors'
import { ContactGroupAvatar, SelectionCheckbox } from './ContactSearch'
import { ct, rowKeyActivate } from './contactsPanelStyles'

type Option = { id: string; name: string; checked: boolean; avatar?: ReactNode }
type Choices = ReadonlyMap<string, boolean>
type Completion = { onClose: () => void; onSaved?: () => void }

/** Membership can be edited from either side. Keep only changes; the other boxes follow live data. */
function Picker({ title, sections, onClose, onSaved, edits, children, disabled }: Completion & {
  title: ReactNode
  sections: { label?: string; options: Option[] }[]
  edits: (changes: Choices) => CategoryEdit[]
  children?: ReactNode
  disabled?: boolean
}) {
  const [changes, setChanges] = useState<Choices>(new Map())
  const [query, setQuery] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const save = async () => {
    setSaving(true)
    try {
      await saveCategories(edits(changes))
      onSaved?.()
      onClose()
    } catch (err) {
      setError(messageForUser(err))
      setSaving(false)
    }
  }
  const needle = query.trim().toLowerCase()
  return <AskSheet title={title} ariaLabel={typeof title === 'string' ? title : ct('categories.add')} onClose={() => { if (!saving) onClose() }}
    actions={<Button variant="primary" className="w-full" disabled={disabled || saving} onClick={() => void save()}>{ct('panel.selectModeDone')}</Button>}>
    {sections.some(section => section.label) && <SearchField value={query} onChange={event => setQuery(event.target.value)}
      placeholder={ct('panel.searchContacts')} aria-label={ct('panel.searchContacts')} />}
    <div className="max-h-[50dvh] overflow-y-auto">
      {sections.map(({ label, options }) => {
        const shown = options.filter(item => item.name.toLowerCase().includes(needle))
        return shown.length > 0 && <div key={label ?? 'categories'}>
          {label && <SectionLabel>{label}</SectionLabel>}
          {shown.map(item => {
            const checked = changes.get(item.id) ?? item.checked
            const toggle = () => {
              if (saving) return
              const next = new Map(changes)
              if (checked !== item.checked) next.delete(item.id)
              else next.set(item.id, !checked)
              setChanges(next)
            }
            return <ListRow key={item.id} role="checkbox" aria-checked={checked} tabIndex={0}
              className="!min-h-[var(--control-h-touch)]" onClick={toggle} onKeyDown={rowKeyActivate(toggle)}
              leading={<><SelectionCheckbox checked={checked} />{item.avatar}</>} title={item.name} />
          })}
        </div>
      })}
      {children}
    </div>
    {error && <AskText tone="danger">{error}</AskText>}
  </AskSheet>
}

/** From a person or a chat (or a desktop selection), choose any number of categories. */
export function CategoryPicker({ members, heading, ...completion }: Completion & { members: string[]; heading?: ReactNode }) {
  const reading = useReplica(contactCategories, [])
  const [creating, setCreating] = useState(false)
  const options = valueOf(reading)?.map(({ id, name, members: held }) => ({
    id, name, checked: members.every(key => held.includes(key)),
  })) ?? []
  const edits = (changes: Choices) => Array.from(changes, ([id, checked]): CategoryEdit =>
    ({ kind: 'members', id, add: checked ? members : [], remove: checked ? [] : members }))
  return <Picker title={heading ?? ct('categories.add')} sections={[{ options }]} edits={edits} disabled={reading.state !== 'value'} {...completion}>
    <RefreshFailed reading={reading} />
    <Button variant="ghost" disabled={reading.state !== 'value'} onClick={() => setCreating(true)}><Plus size={16} />{ct('categories.create')}</Button>
    {creating && <CategoryName members={members} onClose={() => setCreating(false)} />}
  </Picker>
}

/** From a category, choose friends, my agents and group chats, including the chats listed under devices. */
export function CategoryMembers({ category, onClose }: { category: ContactCategory; onClose: () => void }) {
  const { contacts, groupChats, contactsStatus, groupChatsStatus } = useContactsStore()
  const { user } = useAuth()
  const keys = new Set(category.members)
  const people = peopleContacts(contacts).map(person => ({
    id: personKey(person.id), name: displayName(person), checked: keys.has(personKey(person.id)),
    avatar: <Avatar name={displayName(person)} avatarUrl={person.avatar} seed={person.id} size="sm" />,
  }))
  const agents = ownedAgents(contacts, user?.id).map(agent => ({
    id: personKey(agent.id), name: displayName(agent), checked: keys.has(personKey(agent.id)),
    avatar: <Avatar name={displayName(agent)} avatarUrl={agent.avatar} seed={agent.id} size="sm" isAgent />,
  }))
  const groups = groupChats.map(chat => ({
    id: chatKey(chat.id), name: groupDisplayName(chat), checked: keys.has(chatKey(chat.id)),
    avatar: <ContactGroupAvatar group={chat} size="sm" />,
  }))
  const edits = (changes: Choices): CategoryEdit[] => {
    const add: string[] = [], remove: string[] = []
    for (const [id, checked] of changes) (checked ? add : remove).push(id)
    return changes.size ? [{ kind: 'members', id: category.id, add, remove }] : []
  }
  return <Picker title={ct('categories.members')} onClose={onClose} edits={edits}
    sections={[
      { label: ct('common.person'), options: people },
      { label: ct('sectionPane.agents'), options: agents },
      { label: ct('common.groups'), options: groups },
    ]}>
    {contactsStatus === 'error' && <AskText tone="danger">{ct('panel.contactsUnread')}</AskText>}
    {groupChatsStatus === 'error' && <AskText tone="danger">{ct('panel.groupsUnread')}</AskText>}
    {contactsStatus === 'ready' && groupChatsStatus === 'ready' && !people.length && !agents.length && !groups.length && <AskText>{ct('panel.noContacts')}</AskText>}
  </Picker>
}
