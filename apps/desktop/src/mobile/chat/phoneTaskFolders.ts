import type { Device } from '@gugu/core/shared/types/chat'
import { myAgentDirectories, type AgentDirectory } from '@/lib/agentDirectories'
import { useAuth } from '@/store/auth'
import { useChatStore } from '@/store/chatContext'
import type { FolderCardMachine } from '@renderer/features/projects/components/main-panel/project-folder-card'

const NO_DIRECTORIES: AgentDirectory[] = []

/** 一个对话的文件夹:我在这里的(没归档的)agent 的工作目录,按机器、路径各一份(lib/agentDirectories)。 */
export function usePhoneChatDirectories(chatId: string | undefined): AgentDirectory[] {
  const { chats, identitiesById } = useChatStore('chats', 'identitiesById')
  const me = useAuth().user?.id
  const chat = chatId ? chats.find((one) => one.id === chatId) : undefined
  return chat ? myAgentDirectories(chat.member_user_ids ?? [], identitiesById, me) : NO_DIRECTORIES
}

/** 卡上一台机器的样子:名字走 useMachineLabel(手机上说到一台机器只有这一个叫法)。 */
export function folderCardMachine(device: Device, label: (device: Device) => string): FolderCardMachine & { id: string } {
  return { id: device.device_id, label: label(device), online: device.is_online, kind: device.capabilities.host_kind === 'desktop' ? 'computer' : 'server' }
}
