import { messageForUser } from '@/lib/userFacingError';
import { useEffect, useState, type KeyboardEvent } from 'react'
import { messageFileRefOf, parseAttachmentContent } from '@gugu/core/shared/ui/attachmentModels'
import { Download } from '@/lib/icons'
import { translateSessionMessage } from '@/session/renderer/localization/locale-store'
import { subscribeMessageArrivals } from '../../lib/messageArrivals'
import { chatService } from '../../lib/chat'
import { rendererLogger } from '../../lib/log'
import { UI_EVENTS } from '../../lib/uiEvents'
import { useAuth } from '../../store/auth'
import { rpc } from '../../session/renderer/lib/ipc'
import { appsHere } from '../appSlot/appsHere'
import { updateUnasked } from '../appSlot/updateUnasked'
import { LiveForwardMessageDialog } from '../chat/ForwardMessageDialog'
import { useForwardToChats } from '../chat/forwardToChats'
import { useToast } from '../toastContext'
import { ListRow } from '../ui/ListRow'
import { installPackageOf } from './sharedPackages'
import { sharedAppPackages } from './packageReplicas'
import { isExtensionBundle } from './summarizeExtensionBundle'
import { useExtensionWorkspaceRevisions } from './useExtensionWorkspaceRevisions'
import { useAssistantAppStatus } from './useAssistantAppStatus'

const log = rendererLogger('chat/extension-forward')

export interface ExtensionForwardRequest {
  extensionId: string
  name: string
  version: string
}

/**
 * #6646 「转发」 an installed extension: the chat's own forward page. Picking chats packs it and sends it to each like
 * any attachment — one upload per message, as the composer does; exporting to a file is a row on the same page.
 */
export function ExtensionForwardHost() {
  // The shell's other always-mounted duty for App pages: group workspace changes (hook's own note).
  useExtensionWorkspaceRevisions()
  // #1925 And the person's assistant, as an App bound to it may see it.
  useAssistantAppStatus()
  const forwardTo = useForwardToChats()
  const { user } = useAuth()
  const { toast } = useToast()
  // 摩擦单 F66: an App package sent in any chat here (@@@message-arrivals, whatever is on screen) — that chat's list of
  // packages is behind (`sharedAppPackages`), and an App on this device may update itself from it. An announcement
  // names the file only; the message is read whole, by id, only when that name is an App package's.
  const userId = user?.id
  useEffect(() => {
    if (!appsHere || !userId) return undefined
    return subscribeMessageArrivals((accountId, arrivals) => {
      if (accountId !== userId) return
      for (const arrival of arrivals) {
        if (arrival.content_type !== 'attachment' || !isExtensionBundle({ fileName: arrival.preview, mimeType: '' })) continue
        void chatService.getMessageById(arrival.id, userId).then((message) => {
          const meta = message?.content_type === 'attachment' && typeof message.content === 'string' ? parseAttachmentContent(message.content, messageFileRefOf(message)) : null
          if (!message || !meta || !isExtensionBundle(meta)) return
          void sharedAppPackages.refresh(message.chat_id)
          if (meta.source.kind !== 'gone') void updateUnasked(installPackageOf({ source: meta.source, messageId: message.id }))
        }).catch((error: unknown) => log.error({ messageId: arrival.id, error: String(error) }, 'reading a shared App package failed'))
      }
    })
  }, [userId])
  const [request, setRequest] = useState<ExtensionForwardRequest | null>(null)
  useEffect(() => {
    const open = (event: Event) => setRequest((event as CustomEvent<ExtensionForwardRequest>).detail)
    window.addEventListener(UI_EVENTS.forwardExtension, open)
    return () => window.removeEventListener(UI_EVENTS.forwardExtension, open)
  }, [])
  if (!request || !user) return null
  const t = translateSessionMessage
  const close = () => setRequest(null)

  // Packed once, before the first chat is written to; each chat gets it as an attachment, the note after it.
  const pack = async () => {
    const packed = await rpc.extensions.packInstalled({ extensionId: request.extensionId })
    if (!packed.success || !packed.data) {
      log.error({ extensionId: request.extensionId, error: packed.error }, 'packing an extension to forward failed')
      throw new Error(messageForUser(packed.error), { cause: packed.error })
    }
    return [new File([packed.data.bytes], packed.data.fileName, { type: packed.data.mimeType })]
  }

  const exportToFile = async () => {
    close()
    const result = await rpc.extensions.packInstalled({ extensionId: request.extensionId, save: true })
    if (!result.success) {
      log.error({ extensionId: request.extensionId, error: result.error }, 'exporting an extension failed')
      toast(t('extensions.exportFailed'), 'error', messageForUser(result.error))
    } else if (result.data?.saved) {
      toast(t('extensions.exported', { path: result.data.saved }), 'success')
    }
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    void exportToFile()
  }

  return (
    <LiveForwardMessageDialog
      sourceChatId=""
      preview={`${request.name} ${request.version} (.guguext)`}
      topRow={
        <ListRow
          role="button"
          tabIndex={0}
          data-testid="extension-forward-export"
          className="gg-share-apps-row"
          onClick={() => void exportToFile()}
          onKeyDown={onKeyDown}
          leading={<span className="gg-share-apps-icon"><Download size={18} /></span>}
          title={t('extensions.exportArchive')}
        />
      }
      onForward={(targetChatIds, note, sent) => forwardTo([{ kind: 'files', files: pack }], targetChatIds, note, sent)}
      onClose={close}
    />
  )
}
