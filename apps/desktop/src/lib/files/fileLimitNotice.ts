import { resourceOfferLabel } from '@/lib/usage/resourceOffer'
import { resourceLimitMessage } from '@gugu/core/cloud/resourceLimit'
import { sitePage } from '@gugu/core/shared/siteOrigin'
import { sizeLimitText } from '@gugu/core/cloud/attachmentsApi'
import { formatAttachmentSize } from '@gugu/core/shared/ui/attachmentModels'
import { openShellSettings } from '@renderer/lib/open-shell-settings'
import { readMobileShell } from '@/hooks/useMobileShell'
import { i18n } from '@/i18n/runtime'
import { billingLinksAvailable } from '../appLinks'
import { notify, type TransientNoticeSpec } from '../notices'

export function manageFilesAction() {
  return { label: i18n.t('attachmentView.manageFiles', { ns: 'messaging' }), onClick: () => openShellSettings('files') }
}

// Collapse a repeated unit only when both amounts have the same unit.
export function fileUsageRatio(text: string): string {
  return text.replace(/(\d+(?:\.\d+)?)\s*([KMGT]?B)\s*\/\s*(\d+(?:\.\d+)?)\s*\2(?!\w)/, '$1/$3 $2')
}

export function isFileLimit(line: string): boolean {
  return /^(?:团队)?(?:文件 |单个文件|(?:你的|本群)?文件存储|本月下载)/.test(line)
}

/** The public sentence has already passed the same checks as an IPC or persisted refusal. */
export function fileLimitNotice(operation: 'send' | 'download', name: string, error: unknown): TransientNoticeSpec | null {
  const line = resourceLimitMessage(error)
  if (!line || !isFileLimit(line)) return null
  const personal = /^你的文件存储/.test(line)
  const usage = fileUsageRatio(line.replace(/请(?:压缩或拆分后上传|清理不用的文件再上传)。$/, ''))
  const title = operation === 'send'
    ? i18n.t('attachmentView.notSent', { ns: 'messaging', name, usage })
    : i18n.t('attachmentView.notDownloaded', { ns: 'messaging', name, usage })
  if (personal) return { tier: 'error', title, action: manageFilesAction() }
  return { tier: 'error', title, action: /^(?:文件 |单个文件|本月下载)/.test(line) ? pricingAction() : undefined }
}

function pricingAction(): TransientNoticeSpec['action'] {
  if (readMobileShell() || !billingLinksAvailable()) return undefined
  const pricing = sitePage(i18n.language.startsWith('zh') ? 'zh/pricing' : 'en/pricing')
  if (!pricing) return undefined
  return {
    label: i18n.t('capacity.team', { ns: 'messaging', label: resourceOfferLabel() }),
    onClick: () => { if (!readMobileShell() && billingLinksAvailable()) window.open(pricing, '_blank', 'noopener,noreferrer') },
  }
}

/** Files refused where they were picked, dropped, pasted or shared: nothing of them was queued. */
export function fileTooLargeNotice(files: readonly File[], limit: number): TransientNoticeSpec {
  return { tier: 'error', title: fileTooLargeText(files, limit), action: pricingAction() }
}

export function fileTooLargeText(files: readonly File[], limit: number): string {
  const most = sizeLimitText(limit)
  return files.length === 1
    ? i18n.t('attachmentView.tooLargeToAdd', { ns: 'messaging', name: files[0]!.name, size: formatAttachmentSize(files[0]!.size), limit: most })
    : i18n.t('attachmentView.tooLargeToAddMany', { ns: 'messaging', count: files.length, names: files.map(file => file.name).join(i18n.t('shareIntake.listSeparator', { ns: 'messaging' })), limit: most })
}

export function notifyDownloadLimit(name: string, error: unknown): boolean {
  const notice = fileLimitNotice('download', name, error)
  if (!notice) return false
  notify(notice)
  return true
}
