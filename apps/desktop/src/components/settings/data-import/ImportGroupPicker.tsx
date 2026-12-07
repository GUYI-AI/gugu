import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { chatDisplayName } from '@gugu/core/shared/ui/chatModels'
import type { BirthGroup } from '@shared/core/sessions/create-session'
import { chatService } from '@/lib/chat'
import { useAuth } from '@/store/auth'
import { useChatStore } from '@/store/chatContext'
import { ChatPickSheet, type ChatPickRow } from '@/components/chat/ChatPickSheet'
import { sendableConversations, sendablePickRows } from '@/components/chat/forwardMessageUtils'

const NEW_GROUP = 'import:new-group'
const NO_GROUP = 'import:no-group'

/**
 * Before agents are imported, the person says where they go (owner 12-06): a new group named after the source (first, the
 * default), one of their groups, or on their own. The pick sheet is the one forwarding and dispatch use.
 */
export function ImportGroupPicker({ source, count, onPick, onClose }: {
  source: string
  count: number
  /** null: on their own, each at the top of the sidebar. */
  onPick: (group: BirthGroup | null) => void
  onClose: () => void
}) {
  const { t } = useTranslation('main')
  const { user } = useAuth()
  const { chats, identitiesById } = useChatStore('chats', 'identitiesById')
  const [query, setQuery] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const newName = t('settings.dataImport.groupPick.newName', { source })
  const rows = useMemo(() => {
    const name = (chat: Parameters<typeof chatDisplayName>[0]) => chatDisplayName(chat, undefined)
    const groups = chats.filter((chat) => chat.kind === 'group')
    const sendable = sendableConversations(groups, { ownerId: user?.id, query, displayName: name, identitiesById, topics: false })
    const needle = query.trim().toLocaleLowerCase()
    const fresh: ChatPickRow = { id: NEW_GROUP, name: t('settings.dataImport.groupPick.new', { name: newName }),
      avatar: { name: newName, seed: NEW_GROUP, variant: 'group' } }
    return [...(!needle || newName.toLocaleLowerCase().includes(needle) ? [fresh] : []), ...sendablePickRows(sendable, name, identitiesById)]
  }, [chats, identitiesById, newName, query, t, user?.id])

  async function pick(id: string) {
    if (busy || !user) return
    if (id === NO_GROUP) { onPick(null); return }
    setBusy(true)
    try {
      const chatId = id === NEW_GROUP ? (await chatService.createGroupChat(newName, user.id, [])).chat_id : id
      onPick({ chatId, asTask: false })
    } catch {
      setError(t('settings.dataImport.groupPick.failed'))
      setBusy(false)
    }
  }

  return (
    <ChatPickSheet
      title={t('settings.dataImport.groupPick.title', { count, source })}
      testId="import-group-picker"
      single
      rows={rows}
      sections={query.trim() ? [] : [{ id: 'alone', title: t('settings.dataImport.groupPick.or'),
        rows: [{ id: NO_GROUP, name: t('settings.dataImport.groupPick.alone') }] }]}
      selected={new Set()}
      onToggle={(id) => { void pick(id) }}
      query={query}
      onQuery={setQuery}
      placeholder={t('settings.dataImport.groupPick.search')}
      empty={t('settings.dataImport.groupPick.noMatch')}
      error={error}
      actionLabel=""
      onAction={() => {}}
      onClose={onClose}
    />
  )
}
