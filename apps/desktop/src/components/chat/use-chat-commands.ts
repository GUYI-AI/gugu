import { createContext, useState, type RefObject } from 'react'
import type { GroupCollabSnapshot } from '@gugu/core/shared/types/chat'
import { groupRoleRevision, useGroupChatSettings } from './useGroupChatSettings'
import { useCommandProvider } from '@renderer/lib/commands/use-command-provider'
import { useAuth } from '@/store/auth'

export const GroupRenameContext = createContext<{ request: number } | null>(null)

/** Commands reveal the chat's info and its name's editor there; all validation and saving stay there. */
export function useChatCommands({ chatId, isGroup, visible, surface, openSettings, jumpToLatest, snapshot }: {
  chatId: string | null; isGroup: boolean; visible: boolean; surface: RefObject<HTMLElement | null>
  snapshot: GroupCollabSnapshot | null
  jumpToLatest: () => void
  openSettings: () => void
}) {
  const { user } = useAuth()
  const { settings } = useGroupChatSettings(isGroup ? chatId : null, groupRoleRevision(snapshot, user?.id))
  const [rename, setRename] = useState({ chatId, count: 0 })
  useCommandProvider({
    scopeId: 'session-sub',
    surface: 'shell',
    isActive: (element) => visible && !!element && !!surface.current?.contains(element),
    getCommands: () => [{ id: 'chat.scrollToBottom', execute: jumpToLatest }, {
      enabled: settings?.can_manage === true,
      id: 'chat.rename', execute: () => {
        setRename((current) => ({ chatId, count: current.count + 1 }))
        openSettings()
      },
    }],
  })
  return { request: rename.chatId === chatId ? rename.count : 0 }
}
