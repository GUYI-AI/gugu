import { useTranslation } from 'react-i18next'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { AttachmentSource } from '@gugu/core/shared/ui/attachmentModels'
import { isRenderableImage } from '@gugu/core/shared/imageMime.mjs'
import { useCallback } from 'react'
import { noteDeliveryOpened } from '../../lib/asks'
import { openAttachmentImage } from '../../lib/attachmentBytes'
import { openLinkTarget, OpenOffline, OpenSuperseded } from '../../lib/guguLinks'
import { rendererLogger } from '../../lib/log'
import { sentFileSource } from '../../lib/messages/sentFileSource'
import { messageForUser } from '../../lib/userFacingError'
import { notifyDownloadLimit } from '../../lib/files/fileLimitNotice'
import { platform } from '../../platform'
import { askedSince, askMessageFile, asksSoFar } from '../../session/renderer/features/chats/chat-tabs/chat-layouts'
import type { PreviewFile } from './MessageFilePreview'

const fileOpenLog = rendererLogger('chat/file-open')

/**
 * A message's file clicked in its chat: a picture opens in the viewer, any other file as a tab beside the chat — in the App
 * that claims it, found by its folder item, or in the host's preview. A file of no folder item (a whisper's) has no App to
 * ask for: its tab reads it by its message.
 */
export function useOpenMessageFile(chatId: string | null, toast: (message: string, kind: 'error', description?: string) => void): (file: PreviewFile, message?: MessageItem) => void {
  const { t } = useTranslation('messaging')
  const downloadFailed = t('chatArea.downloadFailed')
  return useCallback((file, message) => {
    noteDeliveryOpened(message)
    if (isRenderableImage(file.fileName, file.mimeType)) {
      openAttachmentImage(file.source, file.fileName, message ? { chatId: message.chat_id, messageId: message.id } : undefined)
      return
    }
    if (!chatId) return
    const preview = (source: AttachmentSource) => askMessageFile(chatId, { preview: { ...file, source }, ...(message ? { message } : {}) })
    const open = async () => {
      const mark = asksSoFar()
      let { source } = file
      // A file this device is still sending waits for what its send commits (❌ its upload's own preview until then, another
      // tab after) — unless this chat was asked for something else meanwhile.
      if (source.kind !== 'item' && message?.local_send_state === 'sending') {
        source = await sentFileSource(message.id)
        if (askedSince(chatId, mark)) return
      }
      // iOS has no App host to ask.
      if (source.kind !== 'item' || !(platform.kind === 'electron' || platform.capabilities.mobileApps)) { preview(source); return }
      try {
        await openLinkTarget({ kind: 'file', itemId: source.itemId }, { message, fileName: file.fileName })
      } catch (error) {
        // @@@open-offline - which App opens the file is the backend's answer; offline there is none, so the file opens in
        // the host's preview, which says so and reads it once the link is back (`@@@link-back`), rather than nothing at all.
        if (!(error instanceof OpenOffline)) throw error
        preview(source)
      }
    }
    void open().catch((error: unknown) => {
      if (error instanceof OpenSuperseded) return
      fileOpenLog.error({ error }, 'opening the message file failed')
      if (!notifyDownloadLimit(file.fileName, error)) toast(downloadFailed, 'error', messageForUser(error))
    })
  }, [chatId, downloadFailed, toast])
}
