import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { chatDisplayName } from '@gugu/core/shared/ui/chatModels'
import type { BirthGroup } from '@shared/core/sessions/create-session'
import { chatService } from '@/lib/chat'
import { useAuth } from '@/store/auth'
import { useChatStore } from '@/store/chatContext'
import { Button } from '@/components/ui/Button'
import { Sheet } from '@/components/ui/Sheet'
import { ChatPickSheet } from '@/components/chat/ChatPickSheet'
import { sendableConversations, sendablePickRows } from '@/components/chat/forwardMessageUtils'

const body = 'text-[length:var(--font-body)] leading-[1.5]'
type Name = Parameters<typeof chatDisplayName>[0]
const name = (chat: Name) => chatDisplayName(chat, undefined)

/**
 * Before agents are imported, the person says where they go (owner 12-06/12-07): a new group named after the source (the
 * primary answer), each on its own in the sidebar, or — only when they are in a group already — one of their groups,
 * picked with the pick sheet forwarding and dispatch use. Any group they are in takes their agents (groupInviteAccess).
 */
export function ImportGroupPrompt({ source, count, onPick, onClose }: {
  source: string
  count: number
  /** null: on their own, each at the top of the sidebar. */
  onPick: (group: BirthGroup | null) => void
  onClose: () => void
}) {
  const { t } = useTranslation('main')
  const { user } = useAuth()
  const { chats, identitiesById } = useChatStore('chats', 'identitiesById')
  const [choosing, setChoosing] = useState(false)
  const [query, setQuery] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const newName = t('settings.dataImport.groupPick.newName', { source })
  const groups = useMemo(() => chats.filter((chat) => chat.kind === 'group'), [chats])
  const hasGroups = useMemo(() => sendableConversations(groups, { ownerId: user?.id, query: '', displayName: name, identitiesById, topics: false }).chats.length > 0,
    [groups, identitiesById, user?.id])
  const rows = useMemo(() => {
    if (!choosing) return []
    const sendable = sendableConversations(groups, { ownerId: user?.id, query, displayName: name, identitiesById, topics: false })
    return sendablePickRows(sendable, name, identitiesById)
  }, [choosing, groups, identitiesById, query, user?.id])

  async function createGroup() {
    if (busy || !user) return
    setBusy(true)
    try {
      onPick({ chatId: (await chatService.createGroupChat(newName, user.id, [])).chat_id, asTask: false })
    } catch {
      setError(t('settings.dataImport.groupPick.failed'))
      setBusy(false)
    }
  }

  const title = t('settings.dataImport.groupPick.title', { count, source })
  if (choosing) return (
    <ChatPickSheet
      title={t('settings.dataImport.groupPick.existingTitle')}
      testId="import-group-existing"
      zIndex="var(--z-settings-modal)"
      single
      rows={rows}
      sections={[]}
      selected={new Set()}
      onToggle={(chatId) => onPick({ chatId, asTask: false })}
      query={query}
      onQuery={setQuery}
      placeholder={t('settings.dataImport.groupPick.search')}
      empty={t('settings.dataImport.groupPick.noMatch')}
      actionLabel=""
      onAction={() => {}}
      onClose={() => { setChoosing(false); setQuery('') }}
    />
  )
  return (
    <Sheet onClose={onClose} desktopWidth="400px" mobileFitContent ariaLabel={title} testId="import-group-prompt" zIndex="var(--z-settings-modal)">
      <div className="flex flex-col gap-3 p-[18px]">
        <div className="text-[length:var(--font-title)] font-semibold text-[var(--fg)]">{title}</div>
        <div className={`${body} text-[var(--muted-fg)]`}>{t('settings.dataImport.groupPick.body')}</div>
        {error && <div className={`${body} text-[var(--danger-fg)]`}>{error}</div>}
        <div className="flex flex-col gap-2 pt-1">
          <Button variant="primary" className="w-full" data-testid="import-group-new" disabled={busy} onClick={() => { void createGroup() }}>
            {t('settings.dataImport.groupPick.new')}
          </Button>
          <Button className="w-full" data-testid="import-group-alone" disabled={busy} onClick={() => onPick(null)}>{t('settings.dataImport.groupPick.alone')}</Button>
          {hasGroups && <Button variant="ghost" className="w-full" data-testid="import-group-existing-open" disabled={busy} onClick={() => setChoosing(true)}>
            {t('settings.dataImport.groupPick.existing')}
          </Button>}
        </div>
      </div>
    </Sheet>
  )
}
