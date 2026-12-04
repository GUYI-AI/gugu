import type { TFunction } from 'i18next'
import { resolveFileMimeType } from '@gugu/core/shared/ui/attachmentModels'
import { AttachmentsError } from '@gugu/core/cloud/attachmentsApi'
import { serverDenial, messageForUser } from '@/lib/userFacingError'
import type { Notice } from '@/lib/notices'

/** What a folder rule's refusal says to people: its author's message, or the statement itself (the server's JSON details). */
function folderRuleSaid(details: string | undefined): string {
  try {
    const said = JSON.parse(details ?? '') as { message?: unknown; rule?: unknown }
    return String(said.message ?? said.rule ?? '')
  } catch { return '' }
}

/** Diagnostics stay in the send log. Only recognized failures select user copy. */
export function chatSendFailureReason(error: unknown, t: TFunction<'messaging'>): string {
  if (serverDenial(error)) return messageForUser(error)
  if (error instanceof AttachmentsError) {
    // A sent file lands in the chat's folder, where a folder rule can refuse it: the server says which statement.
    if (error.code === 'workspace_rule_denied') return t('composer.failureReason.folderRule', { said: folderRuleSaid(error.details) })
    if (error.code === 'too_large' || error.status === 413) return t('composer.failureReason.tooLarge')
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

/** The caller passes only uncommitted batch entries; repeated filenames remain separate files. */
export function chatSendFailureNotice(files: File[], error: unknown, t: TFunction<'messaging'>): Notice {
  const guidance = chatSendFailureReason(error, t)
  if (files.length === 0) return { tier: 'error', title: t('composer.sendFailed', { guidance }) }
  if (files.length === 1) return { tier: 'error', title: t('composer.fileSendFailed', { file: fileLabel(files[0], t), guidance }) }
  return {
    tier: 'error',
    title: t('composer.filesSendFailed', { count: files.length, guidance }),
    // @@@measured-once - sonner sizes a notice from its title and description when they change, so the list is
    // shown from the start (scrolling inside its own cap); content that grows later would spill out of the card.
    description: (
      <ul className="max-h-40 overflow-y-auto break-all">
        {files.map((file, index) => <li key={index}>{fileLabel(file, t)}</li>)}
      </ul>
    ),
  }
}
