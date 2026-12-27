import { useEffect, useMemo, useState, type ComponentProps } from 'react'
import { useTranslation } from 'react-i18next'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { useDisplayDevices } from '@/hooks/useCloudComputerName'
import { formatCalendarDay } from '@/i18n/format'
import { recentChatActivity } from '@/lib/contactSearch'
import { heldRoster, onRosterCells } from '@/lib/rosterChanges'
import { pickSections, type PickItem, type PickSection } from '@/lib/pick/pickSections'
import { useDevicesStore } from '@/store/devicesContext'
import { rankPickMatches } from '@/lib/pick/rankMatches'
import { useLiveDeviceSessions } from '@renderer/lib/remote-sessions/session-directory'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { MemberPickerSources } from '../member-picker/MemberPickerSources'
import { pickerModel, pickerSourceLabel } from '../member-picker/memberPickerModel'
import { ChatPickSheet } from './ChatPickSheet'
import { useReplica, valueOf } from '../../lib/replica'
import { myBotList } from './useGroupBots'
import { highlightText } from './highlightText'

type Props = {
  sheet: Omit<ComponentProps<typeof ChatPickSheet>, 'sections'>
  sections: PickSection<PickItem>[]
  expanded: ReadonlySet<string>
  chats: readonly ChatItem[]
  contacts: readonly ContactUser[]
  identities: Readonly<Record<string, Pick<ContactUser, 'type'> | undefined>>
  ownerId?: string
  retiredAssistantId: string | null
}

/** Desktop forwarding only. Member metadata describes existing destinations and never grants a new one. */
export function ForwardMany({ sheet, sections, expanded, chats, contacts, identities, ownerId, retiredAssistantId }: Props) {
  const { t } = useTranslation('messaging')
  const { t: label } = useTranslation('contacts')
  const { translate } = useSessionMessages()
  const [scope, setScope] = useState('all')
  const [openedAt] = useState(() => Date.now())
  const devices = useDisplayDevices(useDevicesStore().devices)
  const live = useLiveDeviceSessions()
  const { query, selected } = sheet
  const needle = query.trim()
  // A roster read while this is open (somebody looked at the room) is taken in: each read hands the index a fresh reader of
  // the held rosters, so the hints follow it; nothing is read for it.
  const [held, setHeld] = useState(() => heldRoster)
  useEffect(() => onRosterCells((viewer) => { if (viewer === ownerId) setHeld(() => (...args: Parameters<typeof heldRoster>) => heldRoster(...args)) }), [ownerId])
  const myBots = valueOf(useReplica(myBotList, []))
  const { model, byId, people, activity, groups } = useMemo(() => {
    const activity = recentChatActivity(chats)
    const model = pickerModel({ contacts: [...contacts], currentUserId: ownerId ?? null, retiredAssistantId, devices, live, recentChats: activity, now: openedAt,
      bots: { mine: new Set((myBots ?? []).map((bot) => bot.id)), returning: new Set() } })
    // Who is in which group, as far as the rosters already held say: opening this reads no roster (@@@roster-cell).
    const groups = new Map<string, string[]>()
    for (const chat of chats) {
      if (chat.kind !== 'group' || !chat.name || !ownerId) continue
      for (const id of held(ownerId, chat.id)?.seats.map(seat => seat.user_id) ?? []) {
        const names = groups.get(id) ?? []
        names.push(chat.name)
        groups.set(id, names)
      }
    }
    return { model, byId: new Map(chats.map(c => [c.id, c])), people: new Map(contacts.map(c => [c.id, c])), activity, groups }
  }, [chats, contacts, devices, live, openedAt, ownerId, retiredAssistantId, held, myBots])

  const labels = new Map([
    ['all', label('memberPicker.allProjects')], ['groups', label('panel.groupSectionTitle')],
    ['topics', translate('palette.topics')], ['people', label('panel.contactSectionTitle')], ['agents', label('panel.agentSectionTitle')],
  ])
  const deviceOf = new Map<string, string>()
  for (const source of model.sources) {
    if (source.kind !== 'device' || source.section.scope === 'unknown') continue
    const key = 'device:' + source.key
    labels.set(key, pickerSourceLabel(source, label))
    for (const { contact } of source.entries) deviceOf.set(contact.id, key)
  }
  // A topic may be in two sections, a person may have both a DM and a contact row.
  // Keep the selected row's id when typing brings an empty DM into view.
  const pickedChats = new Map<string, string>()
  for (const id of selected) {
    const peer = byId.get(id)?.peer_user_id
    if (peer) pickedChats.set(peer, id)
  }
  const unique = new Map<string, PickItem>()
  for (const section of sections) for (const item of section.items) {
    const id = item.sameAs ?? item.id
    if (!unique.has(id) || selected.has(item.id)) unique.set(id, item)
  }
  const rows = [...unique].map(([id, item]) => {
    const chat = byId.get(item.id), contact = people.get(id)
    const kind = chat?.kind === 'group' ? 'groups' : chat?.kind === 'topic' ? 'topics'
      : (contact ?? identities[id])?.type === 'agent' ? 'agents' : 'people'
    const device = deviceOf.get(id)
    const name = device && labels.get(device)
    const parent = item.parentId && byId.get(item.parentId)?.name
    const membership = groups.get(id) ?? []
    const last = model.lastAt.get(id) ?? activity.get(id)
    const detail = parent || membership.join(' · ')
    return {
      ...item, id: pickedChats.get(id) ?? item.id, sourceId: item.id, kind, device, recentAt: last,
      also: [...(item.also ?? []), contact?.display_name, contact?.alias, name, parent, ...membership],
      hint: detail ? highlightText(detail, needle) : item.hint,
      badge: name ? <span className="truncate text-[length:var(--font-caption)] text-[var(--muted-fg)]">{highlightText(name, needle)}</span> : undefined,
      trailing: last ? formatCalendarDay(new Date(last).toISOString()) : undefined,
    }
  })
  const matches = rankPickMatches(rows, needle, row => [row.name, ...row.also], { recentAt: row => row.recentAt ?? 0 })
  const available = new Set(rows.map(row => row.device))
  const active = labels.has(scope) && (!scope.startsWith('device:') || available.has(scope)) ? scope : 'all'
  const belongs = (row: typeof rows[number], key: string) => key === 'all' || row.kind === key || row.device === key
  const counts = (list: typeof rows) => {
    const byScope = new Map<string, number>([['all', list.length]])
    for (const { kind, device } of list) {
      byScope.set(kind, (byScope.get(kind) ?? 0) + 1)
      if (device) byScope.set(device, (byScope.get(device) ?? 0) + 1)
    }
    return byScope
  }
  const found = counts(matches), picked = counts(rows.filter(row => selected.has(row.id)))
  const items = [...labels].filter(([key]) => !key.startsWith('device:') || available.has(key)).map(([key, label]) => ({
    key, label, count: found.get(key) ?? 0, picked: picked.get(key) ?? 0,
  }))
  const visible = matches.filter(row => belongs(row, active))
  const grouped = active === 'all' ? sections.map(section => {
    const ids = new Set(section.items.map(item => item.id))
    return { ...section, recalled: true, items: visible.filter(row => ids.has(row.sourceId)) }
  }) : [{ id: active, recalled: true, items: visible }]
  return <ChatPickSheet {...sheet} sections={pickSections(grouped, query, expanded)}
    placeholder={t('forward.searchSources')} top={active === 'all' ? sheet.top : null}
    sources={<MemberPickerSources items={items} separatorAfter="agents" value={active} onChange={setScope}
      className={available.has('device:local') ? 'w-[232px]' : undefined}
      mobile={false} underline={false} searching={!!needle} />} />
}
