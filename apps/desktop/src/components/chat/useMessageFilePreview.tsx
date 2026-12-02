import { useTranslation } from 'react-i18next'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { useCallback, useContext, useEffect, useRef, useState, type ContextType, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import { createPortal } from 'react-dom'
import { FilePreviewHost } from './filePreviewHost'
import { rendererLogger } from '../../lib/log'
import { messageForUser } from '../../lib/userFacingError'
import { platform } from '../../platform'
import { Sheet } from '../ui/Sheet'
import { useBackLayer } from '../ui/sheetStack'
import { openLinkTarget, OpenSuperseded } from '../../lib/guguLinks'
import { MessageFilePreview, type PreviewFile } from './MessageFilePreview'
import { isRenderableImage } from '@gugu/core/shared/imageMime.mjs'
import { TrackCut } from '@renderer/features/tabs/pane-track-cut'
import { openAttachmentImage } from '../../lib/attachmentBytes'

export type { PreviewFile } from './MessageFilePreview'

const fileOpenLog = rendererLogger('chat/file-open')

type MessageFilePreviewOptions = {
  mobile: boolean
  visible: boolean
  closeRightSurfaces: () => void
  toast: (message: string, kind: 'error', description?: string) => void
  onForward?: (message: MessageItem) => void
  readOnly?: boolean
}
type ActiveFilePreview = { file: PreviewFile; message?: MessageItem; opening: number; closing?: true }

export function useMessageFilePreview({ mobile, visible, closeRightSurfaces, toast, onForward, readOnly = false }: MessageFilePreviewOptions) {
  const { t } = useTranslation('messaging')
  const downloadFailed = t('chatArea.downloadFailed')
  const host = useContext(FilePreviewHost)
  const hosted = host !== null
  const onOpenChange = host?.onOpenChange
  // `closing`: closed, still beside the content until its cell is at nothing (the cut's track lands).
  const [preview, setPreview] = useState<ActiveFilePreview | null>(null)
  const isOpen = preview !== null && !preview.closing
  const onTrack = !(host && 'target' in host) && !mobile
  const opening = useRef(0)
  const restoreRef = useRef<(() => void) | null>(null)
  const open = useCallback((file: PreviewFile, message?: MessageItem, restore: () => void = () => {}) => {
    if (openMessageFileElsewhere(file, message, restore, { readOnly, hosted, toast, downloadFailed })) return
    closeRightSurfaces()
    restoreRef.current = restore ?? null
    setPreview({ file, message, opening: ++opening.current })
  }, [closeRightSurfaces, downloadFailed, hosted, toast, readOnly])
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
  usePreviewNavigation(chatNavigation, isOpen, closeByUser, onOpenChange)
  useEffect(() => { if (mobile && preview && !visible) close() }, [mobile, preview, visible, close])
  const body = preview && <MessageFilePreview key={preview.opening} readOnly={readOnly} fill={hosted || !mobile} onBack={chatNavigation ? closeByUser : undefined} mobile={mobile} file={preview.file} message={preview.message} onForward={readOnly ? undefined : onForward} onClose={closeByUser} />
  const beside = (content: ReactNode) => renderPreviewBeside(content, {
    host, mobile, preview, body, closeByUser, setPreview,
  })
  return { isOpen: !!preview, open, close, beside }
}

function openMessageFileElsewhere(
  file: PreviewFile,
  message: MessageItem | undefined,
  restore: () => void,
  { readOnly, hosted, toast, downloadFailed }: {
    readOnly: boolean
    hosted: boolean
    toast: MessageFilePreviewOptions['toast']
    downloadFailed: string
  },
): boolean {
  if (isRenderableImage(file.fileName, file.mimeType)) {
    openAttachmentImage(file.source, file.fileName, message ? { chatId: message.chat_id, messageId: message.id } : undefined)
    return true
  }
  // App-capable hosts use App-first; iOS keeps the built-in preview without a native App host.
  if (!readOnly && !hosted && file.source.kind === 'item' && (platform.kind === 'electron' || platform.capabilities.mobileApps)) {
    void openLinkTarget({ kind: 'file', itemId: file.source.itemId }, { message, restore, fileName: file.fileName }).catch((error) => {
      if (error instanceof OpenSuperseded) return
      fileOpenLog.error({ error }, 'opening the group file failed')
      toast(downloadFailed, 'error', messageForUser(error))
    })
    return true
  }
  return false
}

function usePreviewNavigation(
  chatNavigation: boolean,
  isOpen: boolean,
  closeByUser: () => void,
  onOpenChange: ((open: boolean) => void) | undefined,
) {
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
}

function renderPreviewBeside(
  content: ReactNode,
  { host, mobile, preview, body, closeByUser, setPreview }: {
    host: ContextType<typeof FilePreviewHost>
    mobile: boolean
    preview: ActiveFilePreview | null
    body: ReactNode
    closeByUser: () => void
    setPreview: Dispatch<SetStateAction<ActiveFilePreview | null>>
  },
) {
  /** `content` with the preview beside it: on the desktop a cut whose preview comes and goes on its track (its width as the
   * side panel's was: 38% of the window, 380–520 px). */
  return host && 'target' in host ? <>{content}{host.target && preview ? createPortal(body, host.target) : null}</> : mobile ? (
    <>{content}{preview && <Sheet fullScreenMobile onClose={closeByUser} ariaLabel={preview.file.fileName} testId="message-file-preview-sheet">{body}</Sheet>}</>
  ) : (
    <TrackCut axis="x" animate onShares={() => {}} onEqualize={() => {}}
      onLanded={preview?.closing ? () => setPreview((now) => (now?.closing ? null : now)) : undefined}
      shares={(span) => { const side = Math.min(520, Math.max(380, 0.38 * window.innerWidth)); return preview ? preview.closing ? [100, 0] : [100 - (100 * side) / span, (100 * side) / span] : [100] }}
      items={[{ id: 'content', min: 0, node: content }, ...(preview ? [{ id: 'file-preview', min: 0, fixed: true, node: body }] : [])]} />
  )
}
