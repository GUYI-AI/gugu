import { chatKey } from '@/lib/contactGrouping'
import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ContactGroupChat, ContactUser } from '@gugu/core/shared/types/contacts'
import { useCommandProvider } from '@renderer/lib/commands/use-command-provider'
import { Search } from '@/lib/icons'
import { recentChatActivity, searchContacts } from '@/lib/contactSearch'
import { normalizeMentionKey } from '@shared/core/search'
import { useShellTabIs } from '@/lib/shellTab'
import { AUTOMATION_TEST_IDS } from '@/lib/automationDom'
import { useChatsWhile } from '../../store/chatContext'
import { ListRow } from '../ui/ListRow'
import { SearchField } from '../ui/SearchField'
import { SectionLabel } from '../ui/SectionLabel'
import { Illustration } from '../ui/Illustration'
import { PaneEmptyState } from '../ui/PaneEmptyState'
import { Button } from '../ui/Button'
import type { ContactsSection } from './contactsSections'
import { buildAgentForest, flattenForest, useAgentParents, type AgentTreeNode } from './contactsAgentTree'
import { SearchHitRow, SearchMap, type Hit } from './ContactsSearchHits'
import { ContactsPageFrame } from './ContactsPageFrame'
import { ContactsGrid } from './ContactsGrid'
import { rowKeyActivate } from './contactsPanelStyles'

// Results follow the sidebar sections and keep each matching agent in its family.
// Desktop Find focuses this field; arrow keys follow the displayed order.

interface DesktopContactSearchOptions {
  query: string
  onQuery: (query: string) => void
  sections: ContactsSection[]
  people: ContactUser[]
  agents: ContactUser[]
  groups: ContactGroupChat[]
  /** 多选时可勾人或群聊，搜索词保留。 */
  pick?: { ids: ReadonlySet<string>; can: (contact: ContactUser) => boolean; onToggle: (contact: ContactUser) => void; onGroup: (group: ContactGroupChat) => void }
  onOpenContact: (contact: ContactUser, sectionKey: string) => void
  onOpenGroup: (group: ContactGroupChat, sectionKey: string) => void
  onSearchEveryone: (number: string) => void
}

export function useDesktopContactSearch({ query, onQuery, sections, people, agents, groups, pick, onOpenContact, onOpenGroup, onSearchEveryone }: DesktopContactSearchOptions): { field: ReactNode; pane: ReactNode | null } {
  const { t } = useTranslation('contacts')
  const onScreen = useShellTabIs('contacts')
  const input = useRef<HTMLInputElement>(null)
  const [active, setActive] = useState(0)
  const needle = query.trim()
  const searching = needle.length > 0
  const chats = useChatsWhile(searching)
  const recentAt = useMemo(() => recentChatActivity(chats), [chats])
  const result = useMemo(() => searchContacts(query, { people, agents, groups, recentAt }), [query, people, agents, groups, recentAt])
  const parents = useAgentParents()
  const bySection = useMemo(() => buildContactSearchSections(result, sections, parents), [result, sections, parents])
  // Keyboard traversal follows the on-screen family and group order, not the ungrouped search ranking.
  const rows = bySection.flatMap((group) => group.hits)
  const digits = normalizeMentionKey(query)
  const lookup = result && rows.length === 0 && /^\d+$/.test(digits) ? digits : null
  const current = Math.min(active, rows.length - 1)

  const open = (row: Hit) => {
    if (row.kind === 'group' && pick) return pick.onGroup(row.hit.item)
    if (row.kind === 'contact' && pick?.can(row.hit.item)) return pick.onToggle(row.hit.item)
    onQuery('')
    setActive(0)
    if (row.kind === 'group') onOpenGroup(row.hit.item, row.section.key)
    else onOpenContact(row.hit.item, row.section.key)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape' && searching) { event.preventDefault(); onQuery(''); return }
    if (lookup && event.key === 'Enter') { event.preventDefault(); onSearchEveryone(lookup); return }
    if (rows.length === 0) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setActive(Math.max(0, Math.min(rows.length - 1, current + (event.key === 'ArrowDown' ? 1 : -1))))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      open(rows[current])
    }
  }

  // app.find focuses the Contacts field even while the session page is hidden; this command belongs to the shell.
  useCommandProvider({
    scopeId: 'session-sub',
    surface: 'shell',
    isActive: () => onScreen,
    getCommands: () => [{ id: 'app.find', execute: () => { input.current?.focus(); input.current?.select() } }],
  })

  const field = <div className="shrink-0 !px-3 !pb-2">
    <SearchField
      variant="nav"
      ref={input}
      data-testid={AUTOMATION_TEST_IDS.contactsSearchInput}
      value={query}
      onChange={(event) => { onQuery(event.target.value); setActive(0) }}
      onKeyDown={onKeyDown}
      placeholder={t('panel.searchContacts')}
      clearLabel={t('friendSearch.clearSearch')}
      onClear={() => onQuery('')}
    />
  </div>
  if (!searching) return { field, pane: null }
  return { field, pane: <ContactsPageFrame testId="contacts-search-results" title={t('searchPane.title', { query: needle })} subtitle={t('searchPane.count', { count: rows.length })}>
    {bySection.map(({ section, hits, forest }) => (
      <section key={section.key}>
        <SectionLabel className="!mt-4">{t('sectionPane.counted', { label: section.title, count: hits.length })}</SectionLabel>
        {forest.length > 0 ? (
          <SearchMap forest={forest} hits={hits} current={rows[current]} pick={pick} onOpen={open} onOpenContact={(c) => { onQuery(''); onOpenContact(c, section.key) }} />
        ) : null}
        <ContactsGrid>
          {hits.filter((row) => section.kind !== 'device' || row.kind === 'group').map((row) => (
            <SearchHitRow key={row.hit.item.id} row={row} picked={row.kind === 'group' ? pick?.ids.has(chatKey(row.hit.item.id)) : pick?.can(row.hit.item) ? pick.ids.has(row.hit.item.id) : undefined} active={row === rows[current]} onOpen={() => open(row)} />
          ))}
        </ContactsGrid>
      </section>
    ))}
    {rows.length === 0 ? (
      lookup ? (
        <ContactsGrid className="!mt-4">
          <ListRow role="button" tabIndex={0} selected onClick={() => onSearchEveryone(lookup)}
            onKeyDown={rowKeyActivate(() => onSearchEveryone(lookup))}
            leading={<div className="grid size-[var(--avatar-sm)] shrink-0 place-items-center text-[var(--muted-fg)]"><Search size={16} /></div>}
            title={t('panel.lookupGuguNumber', { number: lookup })} />
        </ContactsGrid>
      ) : (
        <div className="grid min-h-[60%] place-items-center">
          <PaneEmptyState art={<Illustration name="no-match" />} caption={t('searchPane.empty', { query: needle })}
            hint={t('searchPane.emptyHint')}
            action={<Button variant="secondary" size="sm" data-testid="contacts-search-everyone" onClick={() => onSearchEveryone(needle)}><Search size={15} aria-hidden />{t('searchPane.searchEveryone')}</Button>} />
        </div>
      )
    ) : null}
  </ContactsPageFrame> }
}

function buildContactSearchSections(
  result: ReturnType<typeof searchContacts> | null,
  sections: ContactsSection[],
  parents: ReturnType<typeof useAgentParents>,
) {
  if (!result) return []
  const sectionOf = new Map<string, ContactsSection>()
  for (const section of sections) {
    // Private groups repeat entries from the directory. A search always opens the original section.
    if (section.kind === 'category') continue
    for (const item of [...section.agents, ...section.people, ...section.groups]) sectionOf.set(item.id, section)
  }
  const hits: Hit[] = [
    ...[...result.people, ...result.agents].flatMap((hit) => { const section = sectionOf.get(hit.item.id); return section ? [{ kind: 'contact' as const, hit, section }] : [] }),
    ...result.groups.flatMap((hit) => { const section = sectionOf.get(hit.item.id); return section ? [{ kind: 'group' as const, hit, section }] : [] }),
  ]
  return sections.flatMap((section) => {
    const mine = hits.filter((hit) => hit.section === section)
    if (mine.length === 0) return []
    if (section.kind !== 'device') return [{ section, hits: mine, forest: [] }]
    const agentHits = new Map(mine.flatMap((row) => (row.kind === 'contact' ? [[row.hit.item.id, row] as const] : [])))
    const has = (node: AgentTreeNode): boolean => agentHits.has(node.contact.id) || node.children.some(has)
    const forest = buildAgentForest(section.agents, parents).filter(has)
    const drawn = [...forest.filter((node) => node.children.length > 0), ...forest.filter((node) => node.children.length === 0)]
    const ordered = flattenForest(drawn).flatMap((node) => agentHits.get(node.contact.id) ?? [])
    return [{ section, hits: [...ordered, ...mine.filter((row) => row.kind === 'group')], forest }]
  })
}
