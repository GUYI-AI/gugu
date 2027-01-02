import type { CSSProperties, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { GroupCollabSnapshot } from '@gugu/core/shared/types/chat'
import { GroupFoldersPage } from './GroupFoldersPage'
import type { useGroupFolderDetails } from './useGroupFolderDetails'

/** 群详情里的「设备与文件夹」页。从 GroupMembersSection 拆出来:那个文件行数冻结。 */
export function GroupFoldersSidePage({ chatId, snapshot, viewerId, readOnly, folders, head, bodyStyle, errorLine }: {
  chatId: string
  snapshot: GroupCollabSnapshot | null
  viewerId: string | null
  readOnly: boolean
  folders: ReturnType<typeof useGroupFolderDetails>
  head: (title: ReactNode) => ReactNode
  bodyStyle: CSSProperties
  errorLine: ReactNode
}) {
  const { t } = useTranslation('messaging')
  return <>
    {head(t('group.folders.title'))}
    <div style={bodyStyle}>
      {errorLine}
      <GroupFoldersPage key={chatId} chatId={chatId} mounts={folders.mounts} agents={snapshot?.agents ?? []}
        ownerId={viewerId} readOnly={readOnly} onError={folders.setError} />
    </div>
  </>
}
