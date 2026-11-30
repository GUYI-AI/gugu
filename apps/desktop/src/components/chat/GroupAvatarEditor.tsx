import { useTranslation } from 'react-i18next'
import type { GroupChatSettings } from '@gugu/core/shared/types/chat'
import { useGroupAvatarUpload } from './useGroupAvatarUpload'
import { Avatar } from '../Avatar'
import { AvatarEditControl } from '../AvatarEditControl'

/** The group card and details expose the same face, permissions, image drop and editor. */
export function GroupAvatarControl({ chatId, name, settings, fallbackUrl, size, setAvatarUrl, onError, square, still, testId = 'group-avatar' }: {
  chatId: string
  name: string
  settings: GroupChatSettings | null
  fallbackUrl?: string | null
  size: number
  setAvatarUrl: (url: string | null) => void
  onError: (error: string | null) => void
  square?: boolean
  still?: boolean
  testId?: string
}) {
  const { t } = useTranslation('messaging')
  const canEdit = settings?.can_manage === true
  const url = settings ? settings.avatar_url : fallbackUrl
  const { avatarUploading, handleAvatarFile, handleAvatarReset } = useGroupAvatarUpload({
    chatId, viewerIsManager: canEdit, setAvatarUrl, setActionError: onError,
  })
  return <AvatarEditControl canEdit={canEdit} busy={avatarUploading} hasPicture={!!url} label={t('group.settings.changeAvatar')}
    face={<Avatar variant="group" seed={chatId} name={name} avatarUrl={url} size={size} still={still} />}
    editorFace={<Avatar variant="group" name={name} avatarUrl={url ?? null} seed={chatId} size={96} />}
    onFile={handleAvatarFile} onReset={handleAvatarReset} square={square} testId={testId} editorPrefix="group-avatar" />
}
