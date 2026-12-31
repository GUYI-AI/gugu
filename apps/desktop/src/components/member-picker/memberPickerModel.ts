import type { TFunction } from 'i18next'
import type { AgentType, Device } from '@gugu/core/shared/types/chat'
import { hasProfile, type ContactUser } from '@gugu/core/shared/types/contacts'
import { getAgentTypeLabel, isCloudAgentMarked } from '@gugu/core/shared/enums/agentTypeModels'
import { IMPLICIT_SESSION_HOME_PROJECT_ID } from '@gugu/core/shared/sessionProject'
import { deviceSessionsOf, type DeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory'
import type { ContactSearchField } from '../../lib/contactSearch'
import { groupContacts } from '../../lib/contactsListSort'
import { activityMs, compareByRecentActivity } from '@gugu/core/shared/ui/chatModels'
import { partitionContactsByDevice, type ContactsDeviceSection } from '../contacts/contactsByDevice'

// 选成员(新建群聊与添加成员共用)的候选与来源。只读已经在手的三份:通讯录(friends、ownedAgents)、跨设备任务目录、聊天列表。
// 一行的「最近」= 它那条任务最后一次交互与和它的聊天里较晚的那个。按它排,同智能体的那一种次序(compareByRecentActivity:
// 没打过交道的按建的时刻,再按 id):不分父子、不置顶、不折叠。
// 来源 = 最近(7 天内,人和 Agent 混排)、人(首字母序)、每台设备(那台上的 Agent);人多时靠来源与搜索,❌ 一条竖列翻到底。
// 邀请进话题时最前面多一个「本群」(话题所在群的成员,不必是联系人),默认就在它上面;其余来源 = 所有人和 Agent。

const RECENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

export interface PickerEntry {
  contact: ContactUser
  /** 0 = 没打过交道。 */
  lastAt: number
  /** 任务标题与 Agent 名不同才有(名字就是任务标题的那些 Agent,❌ 重复一遍)。 */
  session: string | null
  project: string | null
}

export type PickerSource =
  | { key: 'group'; kind: 'group'; entries: PickerEntry[] }
  | { key: 'recent'; kind: 'recent'; entries: PickerEntry[] }
  | { key: 'people'; kind: 'people'; entries: PickerEntry[] }
  | { key: string; kind: 'device'; section: ContactsDeviceSection; entries: PickerEntry[] }
  | { key: 'external'; kind: 'external'; entries: PickerEntry[] }
  | { key: 'agents'; kind: 'agents'; entries: PickerEntry[] }

export function pickerSourceLabel(source: PickerSource, t: TFunction<'contacts'>): string {
  if (source.kind === 'group') return t('memberPicker.thisGroup')
  if (source.kind === 'recent') return t('memberPicker.recent')
  if (source.kind === 'people') return t('panel.contactSectionTitle')
  if (source.kind === 'agents') return t('panel.agentSectionTitle')
  if (source.kind === 'external') return t('panel.externalSectionTitle')
  const { scope, displayLabel, key } = source.section
  if (scope === 'local') return displayLabel ? t('memberPicker.localDevice', { name: displayLabel }) : t('panel.localDeviceSectionTitle')
  if (scope === 'cloud') return t('panel.cloudDeviceSectionTitle')
  return scope === 'device' ? (displayLabel ?? key) : t('panel.agentSectionTitle')
}

interface PickerModel {
  people: PickerEntry[]
  agents: PickerEntry[]
  sources: PickerSource[]
  lastAt: ReadonlyMap<string, number>
  /** 一行出现在哪些来源里(搜索时给左栏计数、按来源收窄)。 */
  sourcesOf: (id: string) => string[]
  /** The organization's Agents on offer: on no device of the viewer's, so a row says none. */
  offered: ReadonlySet<string>
  /** `agentTypeOf`: an agent's engine as presence has it (@@@agent-engine); null = not read: no engine to match. */
  searchFields: (contact: ContactUser, agentTypeOf: (agentId: string) => AgentType | null) => [ContactSearchField, string | null][]
}

type AgentSession = { title: string; project: string | null; lastAt: number }

/**
 * 每个 Agent 在跨设备任务目录里的那条任务。桌面的目录只同步别的机器(useRemoteHostsBridge 滤掉本机),
 * 本机读它自己随心跳发布的摘要(deviceSessionsOf 没读到此刻的就是这一份)—— 同一种摘要行,最近动过的在前,有条数上限;上限外的更旧,本来就排在后面。
 */
function agentSessions(devices: readonly Device[], live: Readonly<Record<string, DeviceSessions>>): Map<string, AgentSession> {
  const byAgent = new Map<string, AgentSession>()
  for (const device of devices) {
    const { projects, sessions } = deviceSessionsOf(device, live)
    // 没选仓库的任务住在隐藏的内部项目里(别的机器上的那份 id 带 `~<机器>`):它不是用户的项目,❌ 当项目名显示。
    const projectName = new Map(projects.filter((project) => !isSessionHome(project.id)).map((project) => [project.id, project.name]))
    for (const session of sessions) {
      const id = session.agent?.userId
      if (!id || byAgent.has(id)) continue
      byAgent.set(id, { title: session.title, project: projectName.get(session.projectId) || null, lastAt: (session.lastInteractedAt && Date.parse(session.lastInteractedAt)) || 0 })
    }
  }
  return byAgent
}

const isSessionHome = (projectId: string) => projectId === IMPLICIT_SESSION_HOME_PROJECT_ID || projectId.startsWith(`${IMPLICIT_SESSION_HOME_PROJECT_ID}~`)
/** 工作目录的末级名;独立任务的 `task-home` 是咕咕自己的目录,❌ 当项目名(新建群选成员时 Agent 旁边就写着 task-home)。 */
const folderName = (path: string | null | undefined) => {
  const name = path?.split(/[\\/]/).filter(Boolean).pop() ?? null
  return name === 'task-home' ? null : name
}
const stamp = (entry: PickerEntry) => ({ id: entry.contact.id, activityMs: entry.lastAt || activityMs(null, entry.contact.created_at) })
const byRecent = (a: PickerEntry, b: PickerEntry) => compareByRecentActivity(stamp(a), stamp(b))

/** gugu-dev#2745 The viewer's group bots: none joins anywhere but its own group, so only `returning` (removed from this one) is listed. */
export type PickerBots = { mine: ReadonlySet<string>; returning: ReadonlySet<string> }

const NO_BOTS: PickerBots = { mine: new Set(), returning: new Set() }
const NO_AGENTS: readonly ContactUser[] = []

/**
 * The Agents' sources: one per device, and the organization's on offer with the Agents (gugu-dev team items 177-182) —
 * in the source already called so (no device known), else in one of that name.
 */
function agentSources(sections: ContactsDeviceSection[], offered: PickerEntry[], entryOf: ReadonlyMap<string, PickerEntry>): PickerSource[] {
  const sources = sections.map((section) => ({ key: section.key, kind: 'device' as const, section, entries: section.agents.map((agent) => entryOf.get(agent.id)!).sort(byRecent) }))
  if (!offered.length) return sources
  const unnamed = sources.find((source) => source.section.scope === 'unknown')
  if (!unnamed) return [...sources, { key: 'agents', kind: 'agents', entries: offered }]
  unnamed.entries.push(...offered)
  return sources
}

export function pickerModel({ contacts, group, currentUserId, retiredAssistantId = null, devices, live, recentChats, now, withPeople = true, bots = NO_BOTS, organizationAgents = NO_AGENTS }: {
  contacts: ContactUser[]
  /** Inviting into a topic: its group's members, the 「本群」 source. They are there already, so no contact or invite rule applies. */
  group?: readonly ContactUser[]
  currentUserId: string | null
  /** The retired personal assistant never starts again, so it is no one to add to a group (gugu-dev#2318). */
  retiredAssistantId?: string | null
  devices: Device[]
  live: Readonly<Record<string, DeviceSessions>>
  recentChats: ReadonlyMap<string, number>
  now: number
  /** false = 这里不能拉人进来(没有邀请权限):人不进任何来源与搜索,「人」那一项由调用方说原因。 */
  withPeople?: boolean
  bots?: PickerBots
  /** The organization's Agents that could join this group: nobody's own, so none is among the contacts. */
  organizationAgents?: readonly ContactUser[]
}): PickerModel {
  const sessions = agentSessions(devices, live)
  const people: PickerEntry[] = []
  const agents: PickerEntry[] = []
  for (const contact of contacts) {
    const chatAt = recentChats.get(contact.id) ?? 0
    if (contact.type !== 'agent') {
      if (withPeople) people.push({ contact, lastAt: chatAt, session: null, project: null })
      continue
    }
    // @@@1761 云 agent 不进群;只能拉自己的智能体(通讯录本来只给自己的)。资料还没读到 = 不知道是不是云 agent,先不列。
    if (bots.mine.has(contact.id) && !bots.returning.has(contact.id)) continue
    if (!hasProfile(contact) || isCloudAgentMarked(contact) || contact.id === retiredAssistantId || contact.owner_user_id !== currentUserId) continue
    const session = sessions.get(contact.id)
    agents.push({
      contact,
      lastAt: Math.max(session?.lastAt ?? 0, chatAt),
      session: session && session.title !== contact.display_name ? session.title : null,
      project: session?.project ?? folderName(contact.project_path),
    })
  }
  const offered = organizationAgents.map((contact): PickerEntry => ({ contact, lastAt: recentChats.get(contact.id) ?? 0, session: null, project: null }))
  const offeredIds = new Set(offered.map((entry) => entry.contact.id))
  const contactEntryOf = new Map([...people, ...agents, ...offered].map((entry) => [entry.contact.id, entry]))
  const members = (group ?? []).filter((member) => member.id !== currentUserId)
    .map((member) => contactEntryOf.get(member.id) ?? { contact: member, lastAt: recentChats.get(member.id) ?? 0, session: null, project: null })
  const inGroup = new Set(members.map((entry) => entry.contact.id))
  const groupOnly = members.filter((entry) => !contactEntryOf.has(entry.contact.id))
  const entryOf = new Map([...contactEntryOf, ...groupOnly.map((entry) => [entry.contact.id, entry] as const)])
  const external = agents.filter((entry) => bots.returning.has(entry.contact.id))
  const sections = partitionContactsByDevice(agents.filter((entry) => !bots.returning.has(entry.contact.id)).map((entry) => entry.contact), [], {}, devices, currentUserId).sections.filter((section) => section.agents.length > 0)
  const sectionOf = new Map(sections.flatMap((section) => section.agents.map((agent) => [agent.id, section] as const)))
  const isRecent = (entry: PickerEntry) => entry.lastAt > now - RECENT_WINDOW_MS
  const fromDevices = agentSources(sections, offered, entryOf)
  const agentsKey = fromDevices.find((source) => source.entries.some((entry) => offeredIds.has(entry.contact.id)))?.key
  const sources: PickerSource[] = [
    ...(group ? [{ key: 'group', kind: 'group', entries: [...members].sort(byRecent) } as const] : []),
    // Those on offer lead the list, whether or not one was ever talked to.
    { key: 'recent', kind: 'recent', entries: [...offered, ...[...people, ...agents].filter(isRecent).sort(byRecent)] },
    { key: 'people', kind: 'people', entries: groupContacts(people.map((entry) => entry.contact)).flatMap((group) => group.items.map((contact) => entryOf.get(contact.id)!)) },
    ...fromDevices,
    ...(external.length ? [{ key: 'external', kind: 'external', entries: external.sort(byRecent) } as const] : []),
  ]
  return {
    people: [...people, ...groupOnly.filter((entry) => entry.contact.type !== 'agent')],
    agents: [...agents, ...offered, ...groupOnly.filter((entry) => entry.contact.type === 'agent')],
    sources,
    offered: offeredIds,
    lastAt: new Map([...entryOf].map(([id, entry]) => [id, entry.lastAt])),
    sourcesOf: (id) => {
      const entry = entryOf.get(id)
      if (!entry) return []
      const keys = inGroup.has(id) ? ['group'] : []
      if (!contactEntryOf.has(id)) return keys
      if (offeredIds.has(id)) return [...keys, 'recent', agentsKey!]
      if (isRecent(entry)) keys.push('recent')
      const section = sectionOf.get(id)
      if (bots.returning.has(id)) return [...keys, 'external']
      return entry.contact.type === 'agent' ? (section ? [...keys, section.key] : keys) : [...keys, 'people']
    },
    searchFields: (contact, agentTypeOf) => {
      const entry = entryOf.get(contact.id)
      if (!entry || contact.type !== 'agent') return []
      const section = sectionOf.get(contact.id)
      return [
        ['task', entry.session],
        ['project', entry.project],
        ['device', section?.displayLabel ?? null],
        ['type', ((type) => (type ? getAgentTypeLabel(type) : null))(agentTypeOf(contact.id))],
      ]
    },
  }
}

/** The address book and then the organization's other members, each person once. */
export function withMembers(contacts: ContactUser[], members: readonly ContactUser[]): ContactUser[] {
  const known = new Set(contacts.map((contact) => contact.id))
  return [...contacts, ...members.filter((member) => !known.has(member.id))]
}

/** 一台设备里有不止一个项目时,项目作为这台设备里的一排筛选;一个项目就不出。 */
export function projectsOf(entries: PickerEntry[]): { name: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const entry of entries) if (entry.project) counts.set(entry.project, (counts.get(entry.project) ?? 0) + 1)
  return counts.size > 1 ? [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count) : []
}
