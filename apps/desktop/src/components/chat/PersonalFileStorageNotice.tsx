import { useContext } from 'react'
import { useTranslation } from 'react-i18next'
import { fileUsageRatio, manageFilesAction } from '@/lib/files/fileLimitNotice'
import { useNotice } from '@/lib/notices'
import { useReplica } from '@/lib/replica'
import { SurfaceShownContext } from '@/lib/retainedSurface'
import { resourceUsage } from '@/lib/usage/resources'
import { usageBytes } from '../usage/format'

/** A conversation with files can show the account's own meter. The chat folder
 * and a team's shared pool have different owners and management destinations. */
export function PersonalFileStorageNotice({ userId }: { userId: string }) {
  const { t } = useTranslation('messaging')
  const shown = useContext(SurfaceShownContext)
  const result = useReplica(resourceUsage, shown ? [null, 'personal', true, ['storage_bytes']] : null)
  const known = shown && result.state === 'value' && !result.error
  const item = known ? result.value.items.find(row => row.key === 'storage_bytes' && !row.shared) : undefined
  const used = item ? item.used + item.reserved : 0
  const limit = item?.limit
  const full = limit != null && used >= limit
  const key = `personal-storage:${userId}`
  useNotice(key, item && !item.observe_only && limit != null && (full || item.warning) ? {
    tier: 'warning', ongoing: true, matter: full ? 'full' : 'near',
    title: t(used > limit ? 'attachmentView.myStorageOver' : full ? 'attachmentView.myStorageFull' : 'attachmentView.myStorageNear',
      { amount: fileUsageRatio(`${usageBytes(used)}/${usageBytes(limit)}`) }),
    action: manageFilesAction(),
  } : known ? null : undefined)
  return null
}
