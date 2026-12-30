import { resourceOfferLabel } from '@/lib/usage/resourceOffer'
import { resourceLimitMessage } from '@gugu/core/cloud/resourceLimit'
import { sitePage } from '@gugu/core/shared/siteOrigin'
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
  const reason = fileUsageRatio(line.replace(/请(?:压缩或拆分后上传|清理不用的文件再上传)。$/, ''))
  const title = operation === 'send'
    ? i18n.t('attachmentView.notSent', { ns: 'messaging', name, reason })
    : i18n.t('attachmentView.notDownloaded', { ns: 'messaging', name, reason })
  if (personal) return { tier: 'error', title, action: manageFilesAction() }
  const pricing = /^(?:文件 |单个文件|本月下载)/.test(line) && !readMobileShell() && billingLinksAvailable()
    ? sitePage(i18n.language.startsWith('zh') ? 'zh/pricing' : 'en/pricing') : null
  return {
    tier: 'error', title,
    action: pricing ? {
      label: i18n.t('capacity.team', { ns: 'messaging', label: resourceOfferLabel() }),
      onClick: () => { if (!readMobileShell() && billingLinksAvailable()) window.open(pricing, '_blank', 'noopener,noreferrer') },
    } : undefined,
  }
}

export function notifyDownloadLimit(name: string, error: unknown): boolean {
  const notice = fileLimitNotice('download', name, error)
  if (!notice) return false
  notify(notice)
  return true
}
