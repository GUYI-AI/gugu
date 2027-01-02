import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ImageViewerItem } from '@/lib/imageViewer'
import { getRendererSession } from '@/lib/sessionPublication'
import { chatService } from '@/lib/chat'
import { resolveReplyDelivery } from '@gugu/core/shared/replyDelivery'
import { composeInChat } from '@/session/shared/extensions/app-send-core'
import { composeChatDraft } from '@/lib/composeDraft'
import { chatFiles } from '@/lib/files/attachmentBytes'
import { keepFile } from '@/lib/files/keepFile'
import { saveWithFeedback } from '@/lib/files/saveFeedback'
import { platform } from '@/platform'
import { writeImageBlobToClipboard } from '@/lib/imageClipboard'
import { messageForUser } from '@/lib/userFacingError'
import { useToast } from '../toastContext'
import { useMobileShell } from '@/hooks/useMobileShell'
import { useCopyConfirmation } from '@/hooks/useCopyConfirmation'
import { isOwnedAgent } from '@/lib/agents/ownedAgentConversation'
import { useContactAliases } from '@/hooks/useContactAliases'
import { shownAs } from '@/lib/contactDisplayName'
import { sessionAnnotations } from '@renderer/features/sessions/annotations/session-annotations'
import { useChatStoreReader } from '@/store/chatContext'
import { annotateCaption, type AnnotateDocument } from './annotateModel'
import { annotationItem, hasAnnotationSource } from './annotateSource'

export function useAnnotateActions(item: ImageViewerItem, doc: AnnotateDocument, output: () => Promise<Blob>, onDone: () => void) {
  const { t } = useTranslation('main', { keyPrefix: 'imageAnnotate' })
  const { toast } = useToast()
  const mobile = useMobileShell()
  const readChat = useChatStoreReader()
  const aliases = useContactAliases()
  const { copied, confirm } = useCopyConfirmation(doc)
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null)
  const running = useRef(false)
  // The chat it goes back to: a folder file's is asked here, at the "Done" step that needs it (❌ when the editor opens).
  const sourceOf = async () => (await annotationItem(item)).source
  const filename = `${item.alt.replace(/\.[^/.]+$/, '') || 'image'}-annotated.png`
  const run = async (operation: () => Promise<void>) => {
    if (running.current) return
    running.current = true; setBusy(true); setError(null)
    try { await operation() }
    catch (failure) { setError(messageForUser(failure)) }
    finally { running.current = false; setBusy(false) }
  }
  // A whisper's annotation never joins what the box already holds for other readers.
  const refuseOtherReaders = (chatId: string, peer: string) => {
    const box = readChat()
    const to = box.draftWhispers[chatId]
    if (to === peer) return
    const comments = sessionAnnotations.forConversation({ kind: 'chat', chatId }).items
    if (!box.drafts[chatId]?.trim() && !box.draftAttachments[chatId]?.length && !comments.length) return
    throw new Error(to ? t('boxForOther', { name: shownAs(box.identitiesById[to]?.display_name ?? to, aliases[to]) }) : t('boxForEveryone'))
  }
  const putInComposer = () => run(async () => {
    if (item.replace) {
      await item.replace(new File([await output()], filename, { type: 'image/png' }), annotateCaption(doc, ''))
      onDone(); return
    }
    const source = await sourceOf()
    if (!source) throw new Error(t('noSource'))
    const session = getRendererSession()
    if (!session) throw new Error(t('notSignedIn'))
    // Not a quote, but the original's audience: a whisper's annotation goes back to the same pair.
    const original = source.messageId ? await chatService.getMessageById(source.messageId, session.user.id) : undefined
    const delivery = original?.chat_id === source.chatId ? resolveReplyDelivery({ senderUserId: session.user.id, source: original,
      ownsAgent: (id) => isOwnedAgent(readChat().identitiesById[id], session.user.id) }) : null
    if (source.messageId && !delivery) throw new Error(t('originalUnavailable'))
    const blob = await output()
    const detail = await composeInChat({ account: async () => ({ token: session.access_token, userId: session.user.id }) }, {
      chat: source.chatId, text: annotateCaption(doc, ''),
      images: [{ name: filename, type: 'image/png', bytes: await blob.arrayBuffer() }],
    })
    // The annotated image is the new content; the original is not quoted (owner 11-07).
    const peer = delivery?.isWhisper ? delivery.toUserIds[0] : undefined
    if (peer) refuseOtherReaders(detail.chatId, peer)
    composeChatDraft({ ...detail, ...(peer ? { whisperTo: peer } : {}) })
    onDone()
  })
  const copy = () => run(async () => { await writeImageBlobToClipboard(await output()); if (mobile) confirm(); else toast(t('copied'), 'success') })
  const save = () => run(async () => {
    const result = await keepFile(item.fileSource ? chatFiles(item.fileSource, filename) : [], (leave) =>
      saveWithFeedback(`annotated:${filename}`, filename, leave, async task => task.save(await output(), filename)))
    // Phones and the web say it in the save's own notice.
    if (platform.kind === 'electron' && result.saved && !('announced' in result && result.announced)) toast(t('saved'), 'success')
  })
  const saveToFolder = () => run(async () => {
    const source = await sourceOf()
    if (!source) throw new Error(t('noSource'))
    const blob = await output()
    const { saveFilesToChatFolder } = await import('../appSlot/phoneAppHost')
    await saveFilesToChatFolder(source.chatId, [{ name: filename, bytes: await blob.arrayBuffer(), contentType: 'image/png' }], source.messageId ? [source.messageId] : undefined)
    toast(t('savedToFolder'), 'success')
  })
  return { busy, error, putInComposer, copy, copied: mobile && copied, save, saveToFolder, canCompose: !!item.replace || hasAnnotationSource(item), canSaveToFolder: hasAnnotationSource(item) }
}
