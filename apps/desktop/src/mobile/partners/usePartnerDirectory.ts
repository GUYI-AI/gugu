import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { ContactGroupChat, ContactUser } from '@gugu/core/shared/types/contacts'
import { myAgents } from '@/components/contacts/contactSelectors'
import { sortGroupsByActivity } from '@/components/contacts/groupRowFacts'
import { useMachineLabel } from '@/components/session-watch/useMachineLabel'
import { useRosters } from '@/lib/rosterChanges'
import { useChatStore } from '@/store/chatContext'
import { useDevicesStore } from '@/store/devicesContext'
import { partnerDeviceGroups, partnerFriends } from './partnersModel'

export function usePartnerDirectory(active: boolean, contacts: ContactUser[], rooms: ContactGroupChat[], owner: string) {
  const { t } = useTranslation('contacts')
  const { devices, phones } = useDevicesStore()
  const { label } = useMachineLabel()
  const { chats } = useChatStore('chats')
  const ids = useMemo(() => active ? rooms.map(room => room.id) : [], [active, rooms])
  const rosters = useRosters(ids)
  const machines = useMemo(() => new Map([...(phones ?? []), ...devices].map(device => [device.device_id, label(device)])), [devices, phones, label])
  return useMemo(() => {
    const pinned = new Set(chats.flatMap(chat => chat.is_pinned && chat.peer_user_id ? [chat.peer_user_id] : []))
    const pinsFirst = (a: ContactUser, b: ContactUser) => Number(pinned.has(b.id)) - Number(pinned.has(a.id))
    const groups = sortGroupsByActivity(rooms, chats, new Map(chats.map(chat => [chat.id, !!chat.is_pinned])))
    const agents = myAgents(contacts, owner).filter(agent => agent.owner_user_id === owner).sort(pinsFirst)
    return {
      friends: partnerFriends(contacts).sort(pinsFirst),
      ...partnerDeviceGroups(agents, groups, rosters, machines, t('common.agent')),
    }
  }, [chats, rooms, contacts, owner, rosters, machines, t])
}
