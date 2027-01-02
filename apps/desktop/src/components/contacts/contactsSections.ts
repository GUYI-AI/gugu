import { contactCategories } from '@/lib/contactCategories'
import { categoryRows, type ContactCategory } from '@/lib/contactGrouping'
import { useRosters } from '@/lib/rosterChanges'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { ContactGroupChat, ContactUser } from '@gugu/core/shared/types/contacts'
import { useContactsStore, type ContactsLoadStatus } from '../../store/contactsContext'
import { useDevicesStore } from '../../store/devicesContext'
import { useDisplayDevices } from '@/hooks/useCloudComputerName'
import { ownedAgents } from './contactSelectors'
import { partitionContactsByDevice, type ContactsDeviceScope } from './contactsByDevice'
import { useReplica, valueOf } from '../../lib/replica'
import { myBotList } from '../chat/useGroupBots'
import { useDirectoryWithAliases } from '@/hooks/useDirectoryAliases'

// #5019 通讯录的分组:本机 → 其他设备(各成一组) → (设备表未到时的)Agent → 外部接入 → 个人 → 群聊 → 我的分组。只有我自己的 agent(myAgents)。
// gugu-dev#2745 外部接入:我建的群机器人(别处运行、不在哪台设备上);一个都没有就不出这一组。
// 分组本身只算一次:左栏的计数(ContactsSectionNav)、右边铺开的内容(ContactsSectionPane)、搜索结果的分节读同一份。

export type ContactsSectionKind = 'device' | 'organization' | 'people' | 'groups' | 'category'

export interface ContactsSection {
  /** 'local' | 'unknown' | 设备 key | 'organization' | 'people' | 'groups' | category id */
  key: string
  category?: ContactCategory
  kind: ContactsSectionKind
  scope?: ContactsDeviceScope | 'external'
  title: string
  agents: ContactUser[]
  groups: ContactGroupChat[]
  people: ContactUser[]
  /** 写在名字旁的数;还不知道(countOf)就不写。 */
  count: number | undefined
  /** 主段:空态与「新建 Agent」挂在这里。 */
  primary: boolean
  /** A device section whose known device does not take work now (`online` of the partition); the catch-all section has no device, so never offline. */
  offline?: boolean
}

/** How many there are. None held and the reading not done, or failed: not known, ❌ 0. */
const countOf = (rows: readonly unknown[], status: ContactsLoadStatus) => rows.length > 0 || status === 'ready' ? rows.length : undefined

export function useContactsSections(agents: ContactUser[], people: ContactUser[], groups: ContactGroupChat[], currentUserId?: string | null, active = true): ContactsSection[] {
  const { t } = useTranslation('contacts')
  // #7199 个人助理住的那台那一段,段名是它的名字(用户看不到它住在哪)。
  const devices = useDisplayDevices(useDevicesStore().devices)
  const { contactsStatus, groupChatsStatus } = useContactsStore()
  const rosterIds = useRosters(useMemo(() => groups.map((group) => group.id), [groups]))
  const categories = valueOf(useReplica(contactCategories, active && currentUserId ? [] : null))
  const myBots = valueOf(useReplica(myBotList, []))
  const { people: members, section: organization } = useDirectoryWithAliases()
  return useMemo(() => {
    const owned = ownedAgents(agents, currentUserId)
    const botIds = new Set((myBots ?? []).map((bot) => bot.id))
    const bots = agents.filter((agent) => botIds.has(agent.id))
    const partition = partitionContactsByDevice(agents.filter((agent) => !botIds.has(agent.id)), groups, rosterIds, devices, currentUserId)
    const titleOf = (scope: ContactsDeviceScope, label: string | null, key: string) =>
      scope === 'local' ? t('panel.localDeviceSectionTitle') : scope === 'device' ? label ?? key : t('panel.agentSectionTitle')
    return [
      ...partition.sections.map((s): ContactsSection => ({
        key: s.key, kind: 'device', scope: s.scope, title: titleOf(s.scope, s.displayLabel, s.key),
        agents: s.agents, groups: s.groups, people: [], count: countOf([...s.agents, ...s.groups], contactsStatus), primary: s.key === partition.primaryKey,
        offline: s.scope === 'device' && !s.online,
      })),
      ...(bots.length ? [{ key: 'external', kind: 'device' as const, scope: 'external' as const, title: t('panel.externalSectionTitle'),
        agents: bots, groups: [], people: [], count: bots.length, primary: false }] : []),
      ...(organization ? [{ key: 'organization', kind: 'organization' as const, title: organization.title, agents: [], groups: [], people: [...members], count: organization.count, primary: false }] : []),
      { key: 'people', kind: 'people', title: t('panel.contactSectionTitle'), agents: [], groups: [], people, count: countOf(people, contactsStatus), primary: false },
      { key: 'groups', kind: 'groups', title: t('panel.groupSectionTitle'), agents: [], groups: partition.cloudGroups, people: [], count: countOf(partition.cloudGroups, groupChatsStatus), primary: false },
      ...(categories?.map((category): ContactsSection => {
        const rows = categoryRows(category, people, groups, owned)
        const ready = contactsStatus === 'ready' && groupChatsStatus === 'ready'
        return {
          key: category.id, kind: 'category', title: category.name, category, ...rows,
          count: ready ? rows.people.length + rows.agents.length + rows.groups.length : undefined, primary: false,
        }
      }) ?? []),
    ]
  }, [categories, agents, people, groups, rosterIds, devices, currentUserId, contactsStatus, groupChatsStatus, t, myBots, members, organization])
}
