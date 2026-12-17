import { useTranslation } from 'react-i18next'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { FilePreviewHost } from './filePreviewHost'
import { rendererLogger } from '../../lib/log'
import { messageForUser } from '../../lib/userFacingError'
import { platform } from '../../platform'
import { Sheet } from '../ui/Sheet'
import { useBackLayer } from '../ui/sheetStack'
import { openLinkTarget, OpenOffline, OpenSuperseded } from '../../lib/guguLinks'
import { MessageFilePreview, type PreviewFile } from './MessageFilePreview'
import { isRenderableImage } from '@gugu/core/shared/imageMime.mjs'
import { TrackCut } from '@renderer/features/tabs/pane-track-cut'
import { openAttachmentImage } from '../../lib/attachmentBytes'
import { sendingFileItem } from '../../lib/messages/sendingFileItem'
import { askedSince, asksSoFar } from '../../session/renderer/features/chats/chat-tabs/chat-layouts'

export type { PreviewFile } from './MessageFilePreview'

const fileOpenLog = rendererLogger('chat/file-open')

export function useMessageFilePreview({ mobile, visible, closeRightSurfaces, toast, onForward }: {
  mobile: boolean
  visible: boolean
  closeRightSurfaces: () => void
  toast: (message: string, kind: 'error', description?: string) => void
  onForward?: (message: MessageItem) => void
}) {
  const { t } = useTranslation('messaging')
  const downloadFailed = t('chatArea.downloadFailed')
  const host = useContext(FilePreviewHost)
  const hosted = host !== null
  const onOpenChange = host?.onOpenChange
  // `closing`: closed, still beside the content until its cell is at nothing (the cut's track lands).
  const [preview, setPreview] = useState<{ file: PreviewFile; message?: MessageItem; opening: number; closing?: true } | null>(null)
  const isOpen = preview !== null && !preview.closing
  const onTrack = !(host && 'target' in host) && !mobile
  const opening = useRef(0)
  const restoreRef = useRef<(() => void) | null>(null)
  // @@@no-default-restore - no stand-in closure: a restore is kept with the tab it opens (chat-tab-restores) for as long as
  // that tab lives, and a closure made here holds this hook's scope and, through its callbacks, the whole chat panel.
  const open = useCallback((file: PreviewFile, message?: MessageItem, restore?: () => void) => {
    const showHere = () => {
      closeRightSurfaces()
      restoreRef.current = restore ?? null
      setPreview({ file, message, opening: ++opening.current })
    }
    if (isRenderableImage(file.fileName, file.mimeType)) {
      openAttachmentImage(file.source, file.fileName, message ? { chatId: message.chat_id, messageId: message.id } : undefined)
      return
    }
    // App-capable hosts use App-first; iOS keeps the built-in preview without a native App host. A chat file is opened
    // by its folder item, one way whenever it is clicked: a file this device is still sending waits for the item its send
    // commits (❌ the preview until then, the App after) — unless this chat was asked for something else meanwhile.
    const sending = file.source.kind !== 'item' && message?.local_send_state === 'sending' ? message : null
    if (!hosted && (file.source.kind === 'item' || sending) && (platform.kind === 'electron' || platform.capabilities.mobileApps)) {
      const mark = asksSoFar()
      const item = file.source.kind === 'item' ? Promise.resolve(file.source.itemId) : sendingFileItem(sending!.id)
      void item.then((itemId) => {
        if (sending && askedSince(sending.chat_id, mark)) return
        return openLinkTarget({ kind: 'file', itemId }, { message, ...(restore ? { restore } : {}), fileName: file.fileName })
      }).catch((error) => {
        if (error instanceof OpenSuperseded) return
        // @@@open-offline - which App opens the file is the backend's answer; offline there is none, so the file opens in
        // this preview, which says so and reads it once the link is back (`@@@link-back`), rather than nothing at all.
        if (error instanceof OpenOffline) { showHere(); return }
        fileOpenLog.error({ error }, 'opening the group file failed')
        toast(downloadFailed, 'error', messageForUser(error))
      })
      return
    }
    showHere()
  }, [closeRightSurfaces, downloadFailed, hosted, toast])
  const close = useCallback(() => {
    restoreRef.current = null
    setPreview((now) => (now && onTrack ? { ...now, closing: true } : null))
  }, [onTrack])
  const closeByUser = useCallback(() => {
    const restore = restoreRef.current
    close()
    restore?.()
  }, [close])
  const chatNavigation = host?.chatNavigation === true
  useEffect(() => {
    onOpenChange?.(isOpen)
    return () => onOpenChange?.(false)
  }, [isOpen, onOpenChange])
  const isTopLayer = useBackLayer(closeByUser, chatNavigation && isOpen)
  useEffect(() => {
    if (!chatNavigation || !isOpen) return
    const back = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || !isTopLayer()) return
      event.preventDefault()
      event.stopImmediatePropagation()
      closeByUser()
    }
    window.addEventListener('keydown', back, true)
    return () => window.removeEventListener('keydown', back, true)
  }, [chatNavigation, isOpen, isTopLayer, closeByUser])
  useEffect(() => { if (mobile && preview && !visible) close() }, [mobile, preview, visible, close])
  const body = preview && <MessageFilePreview key={preview.opening} fill={hosted || !mobile} onBack={chatNavigation ? closeByUser : undefined} mobile={mobile} file={preview.file} message={preview.message} onForward={onForward} onClose={closeByUser} />
  // Desktop keeps the 380–520 px preview track until its close animation lands.
  const beside = (content: ReactNode) => host && 'target' in host ? <>{content}{host.target && preview ? createPortal(body, host.target) : null}</> : mobile ? (
    <>{content}{preview && <Sheet fullScreenMobile onClose={closeByUser} ariaLabel={preview.file.fileName} testId="message-file-preview-sheet">{body}</Sheet>}</>
  ) : (
    <TrackCut axis="x" animate onShares={() => {}} onEqualize={() => {}}
      onLanded={preview?.closing ? () => setPreview((now) => (now?.closing ? null : now)) : undefined}
      shares={(span) => { const side = Math.min(520, Math.max(380, 0.38 * window.innerWidth)); return preview ? preview.closing ? [100, 0] : [100 - (100 * side) / span, (100 * side) / span] : [100] }}
      items={[{ id: 'content', min: 0, node: content }, ...(preview ? [{ id: 'file-preview', min: 0, fixed: true, node: body }] : [])]} />
  )
  return { isOpen: !!preview, open, close, beside }
}
