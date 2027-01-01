import type { TFunction } from 'i18next'
import { resolveFileMimeType } from '@gugu/core/shared/ui/attachmentModels'
import { AttachmentsError, attachmentSizeLimit } from '@gugu/core/cloud/attachmentsApi'
import { serverDenial, messageForUser } from '@/lib/userFacingError'
import type { TransientNoticeSpec } from '@/lib/notices'
import { folderRuleSendRefusal } from '@/lib/files/folderRuleRefusal'
import { transferBudgetText } from '@/lib/files/transferBudgetText'
import { fileLimitNotice } from '@/lib/files/fileLimitNotice'

/** Diagnostics stay in the send log. Only recognized failures select user copy. */
export function chatSendFailureReason(error: unknown, t: TFunction<'messaging'>): string {
  if (serverDenial(error)) return messageForUser(error)
  // A used-up transfer allowance (`@@@transfer-full`, a 429 too) is that, ❌ "too many sends".
  const full = transferBudgetText(error)
  if (full) return full
  // A sent file lands in the chat's folder, where a folder rule can refuse it: the server says which statement.
  const refused = folderRuleSendRefusal(error)
  if (refused) return refused
  if (error instanceof AttachmentsError) {
    if (error.code === 'too_large' || error.status === 413) {
      const limit = attachmentSizeLimit(error)
      return limit ? t('composer.failureReason.overLimit', { limit }) : t('composer.failureReason.tooLarge')
    }
    if (error.status === 401) return t('composer.failureReason.signIn')
    if (error.status === 403) return t('composer.failureReason.denied')
    if (error.status === 429) return t('composer.failureReason.busy')
  }
  const message = error instanceof Error ? error.message : ''
  if (message === t('composer.attachmentContextMissing')) return t('composer.failureReason.chatUnavailable')
  if (message === t('composer.attachmentSendTimedOut')) return t('composer.failureReason.timeout')
  return t('composer.failureReason.unavailable')
}

function fileLabel(file: File, t: TFunction<'messaging'>): string {
  const mime = resolveFileMimeType(file)
  const kind = mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'audio' : 'file'
  return t('composer.failedFileLabel', { kind: t(`composer.failedFileKind.${kind}`), name: file.name })
}

/** The caller passes only uncommitted batch entries; repeated filenames remain separate files. `unreturned`: words that
 *  could not go back into the box, shown so they are not lost. */
export function chatSendFailureNotice(files: File[], error: unknown, t: TFunction<'messaging'>, unreturned?: string): TransientNoticeSpec {
  const guidance = chatSendFailureReason(error, t)
  const words = unreturned ? <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words select-text">{unreturned}</p> : undefined
  if (files.length === 0) return { tier: 'error', title: t('composer.sendFailed', { guidance }), description: words }
  if (files.length === 1) {
    const notice = fileLimitNotice('send', files[0].name, error)
    if (notice) return { ...notice, description: words }
    return { tier: 'error', title: t('composer.fileSendFailed', { file: fileLabel(files[0], t), guidance }), description: words }
  }
  return {
    tier: 'error',
    title: t('composer.filesSendFailed', { count: files.length, guidance }),
    // @@@measured-once - sonner sizes a notice from its title and description when they change, so the list is
    // shown from the start (scrolling inside its own cap); content that grows later would spill out of the card.
    description: (
      <>
        {words}
        <ul className="max-h-40 overflow-y-auto break-all">
          {files.map((file, index) => <li key={index}>{fileLabel(file, t)}</li>)}
        </ul>
      </>
    ),
  }
}
