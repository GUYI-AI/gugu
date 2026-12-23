import { useEffect, useLayoutEffect, useMemo, useReducer, useRef } from 'react'
import { createPortal } from 'react-dom'
import { engineIdForAgentType } from '@gugu/core/shared/agentModelSelection'
import { useContactsStore } from '@/store/contactsContext'
import { useDevicesStore } from '@/store/devicesContext'
import { getAgentPresenceSnapshot, subscribeAgentPresence } from '@/lib/agentPresenceStore'
import { useReadContacts } from '@/hooks/useReadContacts'
import { useGroupMemberships } from '../contacts/agentContactRequest'
import { BatchPanel } from './BatchPanel'
import { createDesktopPort } from './desktopPort'
import type { Target } from './batch'

export function BatchManager({ owner, onClose }: { owner: string; onClose: () => void }) {
  useReadContacts()
  const { contacts, groupChats, contactsStatus, groupChatsStatus } = useContactsStore()
  const { devices } = useDevicesStore()
  const memberships = useGroupMemberships(groupChats)
  const mine = contacts.filter((x) => x.type === 'agent' && x.owner_user_id === owner && !x.removed_at)
  const ids = mine
    .map((x) => x.id)
    .sort()
    .join(',')
  const [, changed] = useReducer((n) => n + 1, 0)
  useEffect(() => {
    const stop = ids ? ids.split(',').map((id) => subscribeAgentPresence(id, changed)) : []
    return () => {
      for (const release of stop) release()
    }
  }, [ids])
  const groups: Target[] = groupChats.map((g) => ({
    key: 'group',
    id: g.id,
    number: g.public_id,
    name: g.name,
    role: g.my_role,
    listeners: memberships.activeListeners(g.id),
    disabled: g.status && g.status !== 'active' ? '群状态不可用' : undefined,
  }))
  const agents: Target[] = mine.map((a) => {
    const state = getAgentPresenceSnapshot(a.id)
    const p = state?.payload
    const engine = p?.agentType && engineIdForAgentType(p.agentType)
    const cloud = devices.some((d) => d.device_id === p?.deviceId && d.cloud_computer !== undefined)
    const removed = p?.accountStatus === 'removed' || state?.status === 'removed' || state?.status === 'archived'
    return {
      key: 'agent',
      id: a.id,
      number: a.gugu_number,
      name: a.display_name,
      groups: memberships.all(a.id).map((g) => g.id),
      device: cloud ? undefined : (p?.deviceId ?? undefined),
      engine: engine || undefined,
      disabled: removed ? '已停用' : undefined,
      status: state?.error || !state?.deviceOnline ? 'offline' : state.status,
    }
  })
  const current = useRef({ targets: [...groups, ...agents], devices })
  useLayoutEffect(() => {
    current.current = { targets: [...groups, ...agents], devices }
    return () => {
      current.current = { targets: [], devices: [] }
    }
  })
  const port = useMemo(
    () =>
      createDesktopPort(owner, {
        find: (id) => current.current.targets.find((t) => t.id === id),
        local: (id) => current.current.devices.some((d) => d.device_id === id && d.is_current_device),
      }),
    [owner],
  )
  const status = [contactsStatus, groupChatsStatus, memberships.state]
  const notice = status.includes('error')
    ? '群、成员或联系人读取失败，列表可能不完整，请关闭后重试。'
    : status.some((s) => s !== 'ready')
      ? '正在读取群与联系人，跨群范围以已加载成员为准。'
      : ''
  return createPortal(
    <BatchPanel groups={groups} agents={agents} port={port} notice={notice} onClose={onClose} />,
    document.body,
  )
}
