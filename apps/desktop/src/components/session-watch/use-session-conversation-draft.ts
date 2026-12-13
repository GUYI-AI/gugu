import { useCallback, useLayoutEffect, useSyncExternalStore, type RefObject, type SetStateAction } from 'react'
import type { PromptEditorRef } from '@gugu/session-ui/react/components'
import { useChatDraft } from '@/components/chat/useChatDraft'
import { clearCapturedNativeDraft, nativeDraftSnapshot, readNativeOfflineDraft, subscribeNativeOfflineDraft, writeNativeOfflineDraft } from '@/lib/nativeOfflineDraft'
import { state as sessionInputs, useSessionInputAccount } from '@/lib/outbox/kinds/sessionInput'
import { appendToDraft, useChatStore } from '@/store/chatContext'

const flushed = () => {}

/** Desktop native timelines hand the same durable text to ACP; phone drafts keep their existing store. */
export function useSessionConversationDraft(deviceId: string, sessionId: string, nativeOffline: boolean, editor?: RefObject<PromptEditorRef | null>) {
  const chatId = `session:${deviceId}/${sessionId}`
  const chat = useChatDraft(chatId)
  const { writeDraft, registerDraftEditor } = useChatStore('writeDraft', 'registerDraftEditor')
  const { text: chatText, setText: setChatText, flush: flushChat, markEdited } = chat
  const account = useSessionInputAccount()
  const readNative = useCallback(() => nativeOffline && account ? nativeDraftSnapshot(deviceId, sessionId) : undefined, [nativeOffline, account, deviceId, sessionId])
  const kept = useSyncExternalStore(subscribeNativeOfflineDraft, readNative, readNative)
  useLayoutEffect(() => {
    if (nativeOffline && account) return
    return registerDraftEditor(chatId, () => editor?.current ?? null)
  }, [nativeOffline, account, chatId, registerDraftEditor, editor])
  useLayoutEffect(() => {
    if (!nativeOffline || !account || !chatText) return
    // Migrate the desktop copy once so ACP cannot reopen stale text.
    const stored = readNativeOfflineDraft(deviceId, sessionId)
    writeNativeOfflineDraft(deviceId, sessionId, appendToDraft(stored, chatText))
    setChatText(''); flushChat()
  }, [nativeOffline, account, deviceId, sessionId, chatText, setChatText, flushChat])
  const setText = useCallback((update: SetStateAction<string>) => {
    markEdited()
    const previous = readNativeOfflineDraft(deviceId, sessionId)
    const text = typeof update === 'function' ? update(previous) : update
    if (previous !== text) writeNativeOfflineDraft(deviceId, sessionId, text)
  }, [deviceId, sessionId, markEdited])
  // Capture the original slot; the response may land after a session switch.
  const restoreNote = (note: string) => {
    const own = sessionInputs()
    if (!account || own.accountId !== account || !own.valid()) return
    if (nativeOffline) setText(previous => appendToDraft(previous, note))
    else writeDraft(chatId, { at: 'end', text: note })
  }
  const committed = useCallback((submitted: string) => {
    const own = sessionInputs()
    if (!account || own.accountId !== account || !own.valid()) return
    if (nativeOffline) {
      if (kept) clearCapturedNativeDraft(account, deviceId, sessionId, kept.version ?? kept)
    } else writeDraft(chatId, { clearIf: submitted })
  }, [nativeOffline, account, deviceId, sessionId, chatId, writeDraft, kept])
  return nativeOffline && account ? {
    text: kept?.text ?? '', setText, committed, restoreNote, revisionOf: chat.revisionOf,
    // Native text is persisted synchronously by the existing nativeOfflineDraft writer.
    flush: flushed,
  } : { ...chat, committed, restoreNote }
}
