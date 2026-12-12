import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { GroupNameInlineEdit } from './GroupNameInlineEdit'
import { writeGroupSettings } from './useGroupChatSettings'

export function TopicNameEdit({ chatId, name, canEdit, hero }: {
  chatId: string
  name: string | null
  canEdit: boolean
  hero?: boolean
}) {
  const { t } = useTranslation('messaging')
  // Show the confirmed spelling until the conversation's own name catches up.
  const [renamed, setRenamed] = useState<string | null>(null)
  useEffect(() => { setRenamed(null) }, [chatId, name])
  return <GroupNameInlineEdit name={renamed ?? name} canEdit={canEdit} hero={hero}
    labels={{ editHint: t('group.renameHintTopic'), placeholder: t('group.renamePlaceholderTopic') }}
    onCommit={async (next) => { setRenamed((await writeGroupSettings(chatId, { name: next })).name) }} />
}
