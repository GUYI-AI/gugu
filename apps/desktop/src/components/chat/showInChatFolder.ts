import { chatFolderOf } from '@/lib/messages/chatFolder'
import { openPanelItem } from '@renderer/features/chats/chat-tabs/chat-layouts'
import { folderItem } from '@renderer/features/chats/chat-tabs/chat-panel-item'

/** Reveal the entry in its chat, independently of copies saved on this machine. */
export async function showInChatFolder(chatId: string, itemId: string, from?: string) {
  const folder = await chatFolderOf(itemId)
  openPanelItem(chatId, folderItem(), { from, viewState: { root: 'chat', folder, reveal: itemId } })
}
