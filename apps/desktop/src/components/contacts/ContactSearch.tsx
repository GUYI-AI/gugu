import { groupDisplayName } from '@gugu/core/shared/ui/chatModels'
import type { TFunction } from 'i18next'
import { Fragment, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ContactGroupChat, ContactUser } from '@gugu/core/shared/types/contacts'
import { Check, Search } from '@/lib/icons'
import { cn } from '@/lib/cn'
import { AUTOMATION_TEST_IDS } from '../../lib/automationDom'
import { useShellTabIs } from '../../lib/shellTab'
import { recentChatActivity, searchContacts, type ContactSearchHit } from '../../lib/contactSearch'
import { displayName } from '../../lib/contactsListSort'
import { graphemes, normalizeMentionKey } from '../../lib/mentionMatch'
import { useChatsWhile } from '../../store/chatContext'
import { Avatar } from '../Avatar'
import { ListRow } from '../ui/ListRow'
import { HeaderSearch } from '../ui/HeaderSearch'
import { SectionLabel } from '../ui/SectionLabel'

// 手机查询时显示命中的人、Agent、群，浏览区只隐藏。桌面用 ContactsSearchPane。
// 焦点留在搜索框，↑↓ 选行，回车打开；输入本身不会打开结果。

export function ContactGroupAvatar({ group, size }: { group: ContactGroupChat; size: 'sm' | 'md' | 'lg' | number }) {
  return <Avatar name={groupDisplayName(group)} avatarUrl={group.avatar_url} seed={group.id} variant="group" size={size} />
}

export function SelectionCheckbox({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'grid h-[var(--avatar-xs)] w-[var(--avatar-xs)] shrink-0 self-center place-items-center rounded-full border !mr-2 text-[var(--primary-fg)]',
        checked ? 'border-[var(--primary)] bg-[var(--primary)]' : 'border-[var(--border-strong)] bg-transparent',
      )}
    >
      {checked ? <Check size={12} /> : null}
    </span>
  )
}

type Row =
  | { kind: 'contact'; hit: ContactSearchHit<ContactUser> }
  | { kind: 'group'; hit: ContactSearchHit<ContactGroupChat> }
  | { kind: 'lookup'; number: string }

function searchRows(result: ReturnType<typeof searchContacts>, query: string, t: TFunction<'contacts'>) {
  const sections = result ? [
    { key: 'people', label: t('panel.contactSectionTitle'), rows: result.people.map((hit): Row => ({ kind: 'contact', hit })) },
    { key: 'agents', label: t('panel.agentSectionTitle'), rows: result.agents.map((hit): Row => ({ kind: 'contact', hit })) },
    { key: 'groups', label: t('panel.groupSectionTitle'), rows: result.groups.map((hit): Row => ({ kind: 'group', hit })) },
  ].filter((section) => section.rows.length > 0) : []
  const number = normalizeMentionKey(query)
  const lookup: Row[] = result && sections.length === 0 && /^\d+$/.test(number) ? [{ kind: 'lookup', number }] : []
  return { sections, lookup, rows: [...sections.flatMap((section) => section.rows), ...lookup] }
}

function matchRowProps(row: Exclude<Row, { kind: 'lookup' }>, avatarSize: 'md' | 'sm', t: TFunction<'contacts'>) {
  const { kind, hit } = row
  const name = kind === 'group' ? groupDisplayName(hit.item) : displayName(hit.item)
  const leading = kind === 'group'
    ? <ContactGroupAvatar group={hit.item} size={avatarSize} />
    : <Avatar name={hit.item.display_name} avatarUrl={hit.item.avatar} seed={hit.item.id} size={avatarSize} isAgent={hit.item.type === 'agent'} />
  return {
    [kind === 'group' ? 'data-group-id' : 'data-contact-id']: hit.item.id,
    leading,
    title: <Marked text={name} hits={hit.field === 'title' ? hit.hits : []} />,
    subtitle: hit.field === 'title' ? undefined : <span>{hit.field === 'original' ? t('profile.originalName') : kind === 'group' ? t('groupDetail.number') : t('common.guguNumber')} <Marked text={hit.text} hits={hit.hits} /></span>,
  }
}

/** 命中的字满墨、其余降到 muted:靠前景填充度区分,不加粗、不换色相。 */
export function Marked({ text, hits }: { text: string; hits: number[] }) {
  if (hits.length === 0) return <>{text}</>
  const on = new Set(hits)
  const runs: { at: number; hit: boolean; text: string }[] = []
  for (const { segment, index } of graphemes.segment(text)) {
    const last = runs.at(-1)
    if (last && last.hit === on.has(index)) last.text += segment
    else runs.push({ at: index, hit: on.has(index), text: segment })
  }
  return <>{runs.map((run) => <span key={run.at} className={run.hit ? 'text-[var(--fg)]' : 'text-[var(--muted-fg)]'}>{run.text}</span>)}</>
}

export function ContactSearch({ query, onQuery, mobile = false, head = () => undefined, people, agents, groups, onOpenContact, onOpenGroup, onSearchEveryone, children }: {
  query: string
  onQuery: (query: string) => void
  mobile?: boolean
  /** 页头。框收在页头的放大镜里(ui/HeaderSearch)。 */
  head?: (searchButton: ReactNode) => ReactNode
  people: ContactUser[]
  agents: ContactUser[]
  groups: ContactGroupChat[]
  onOpenContact: (contact: ContactUser) => void
  onOpenGroup: (group: ContactGroupChat) => void
  onSearchEveryone: (text: string) => void
  /** 没有关键词时的浏览视图(滚动区本身)。 */
  children: ReactNode
}) {
  // 手机:这一页此刻在屏上(见 HeaderSearch)。Read here, not threaded from the panel (@@@shell-tab-store).
  const onScreen = useShellTabIs('contacts')
  const { t } = useTranslation('contacts')
  const chats = useChatsWhile(query.trim().length > 0)
  const [active, setActive] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)
  const recentAt = useMemo(() => recentChatActivity(chats), [chats])
  const result = useMemo(() => searchContacts(query, { people, agents, groups, recentAt }), [query, people, agents, groups, recentAt])

  const { sections, lookup, rows } = searchRows(result, query, t)
  const current = Math.min(active, rows.length - 1)

  const open = (row: Row) => {
    if (row.kind === 'lookup') onSearchEveryone(row.number)
    else if (row.kind === 'group') onOpenGroup(row.hit.item)
    else onOpenContact(row.hit.item)
  }
  const changeQuery = (value: string) => { onQuery(value); setActive(0) }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (rows.length === 0 || event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const next = Math.max(0, Math.min(rows.length - 1, current + (event.key === 'ArrowDown' ? 1 : -1)))
      setActive(next)
      listRef.current?.querySelector(`[data-search-row="${next}"]`)?.scrollIntoView({ block: 'nearest' })
    } else if (event.key === 'Enter') {
      event.preventDefault()
      open(rows[current])
    }
  }

  const renderRow = (row: Row, index: number) => {
    const common = {
      role: 'button', tabIndex: 0, mobile, 'data-search-row': index,
      selected: !mobile && index === current,
      onClick: () => { setActive(index); open(row) },
      onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => { if (event.key === 'Enter') { event.preventDefault(); open(row) } },
    } as const
    const avatarSize = mobile ? 'md' : 'sm'
    if (row.kind === 'lookup') return <ListRow key="lookup" {...common}
      leading={<div className={cn('grid shrink-0 place-items-center text-[var(--muted-fg)]', mobile ? 'size-[var(--avatar-md)]' : 'size-[var(--avatar-sm)]')}><Search size={16} /></div>}
      title={t('panel.lookupGuguNumber', { number: row.number })} />
    return <ListRow key={row.hit.item.id} {...common} {...matchRowProps(row, avatarSize, t)} />
  }

  let index = 0
  return (
    <>
      <HeaderSearch mobile active={onScreen} value={query} onChange={changeQuery} onKeyDown={onKeyDown} placeholder={t('panel.searchContacts')} testId={AUTOMATION_TEST_IDS.contactsSearchInput}>{head}</HeaderSearch>
      {result ? (
        <div ref={listRef} data-testid="contacts-search-results" className="flex-1 overflow-y-auto !px-2 !pb-3">
          {sections.map((section) => (
            <Fragment key={section.key}>
              <SectionLabel className="gg-c-sec-h !mt-3">{section.label}</SectionLabel>
              {section.rows.map((row) => renderRow(row, index++))}
            </Fragment>
          ))}
          {sections.length === 0 ? <p className="!m-0 !px-2 !py-3 text-[length:var(--font-body)] text-[var(--text-secondary)]">{t('common.noMatches')}</p> : null}
          {lookup.map((row) => renderRow(row, index++))}
        </div>
      ) : null}
      <div data-testid="contacts-browse" className={result ? 'hidden' : 'contents'}>{children}</div>
    </>
  )
}
