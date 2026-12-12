import { useEffect } from 'react'
import { readComposerVerbChat, takeComposerCarry, useComposerVerb } from '../../lib/composerVerbBridge'
import { useChatStore } from '../../store/chatContext'

/**
 * 选了「新任务 / 定时任务」:会话页那一侧换上它的框,这个框整个收起(返回 true)。
 * 点了那个框标签上的 ×:写的话交回编辑器。
 */
export function useComposerVerbTakeover(chatId: string | null | undefined): boolean {
  const { writeDraft } = useChatStore('writeDraft')
  const verb = useComposerVerb(chatId)
  const chosen = verb !== null
  useEffect(() => {
    const back = chosen || !chatId ? '' : takeComposerCarry(chatId)
    if (back) writeDraft(chatId, back)
  }, [chosen, chatId, writeDraft])
  // A group's Create Agent page lies over the whole chat (group-agent-creation.tsx), which stays laid out under it: its box
  // stays too, so the chat does not change shape when the page goes and the card just sent does not move.
  const overTheChat = verb === 'task' && !!chatId && readComposerVerbChat(chatId)?.joinable === true
  return chosen && !overTheChat
}
