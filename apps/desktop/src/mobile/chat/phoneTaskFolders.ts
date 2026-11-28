import { myAgentDirectories, type AgentDirectory } from '@/lib/agentDirectories'
import { useAuth } from '@/store/auth'
import { useChatStore } from '@/store/chatContext'

const NO_DIRECTORIES: AgentDirectory[] = []

/** 一个对话的文件夹:我在这里的(没归档的)agent 的工作目录,按机器、路径各一份(lib/agentDirectories)。 */
export function usePhoneChatDirectories(chatId: string | undefined): AgentDirectory[] {
  const { chats, identitiesById } = useChatStore('chats', 'identitiesById')
  const me = useAuth().user?.id
  const chat = chatId ? chats.find((one) => one.id === chatId) : undefined
  return chat ? myAgentDirectories(chat.member_user_ids ?? [], identitiesById, me) : NO_DIRECTORIES
}
