import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { chatDisplayName } from '@gugu/core/shared/ui/chatModels'
import type { BirthGroup } from '@shared/core/sessions/create-session'
import { chatService } from '@/lib/chat'
import { notify } from '@/lib/notices'
import { confirmNewAgent } from '@/lib/groups/inviteConfirm'
import { resourceLimitMessage } from '@gugu/core/cloud/resourceLimit'
import { messageForUser } from '@/lib/userFacingError'
import { useAuth } from '@/store/auth'
import { useChatStore } from '@/store/chatContext'
import { Button } from '@/components/ui/Button'
import { AskSheet, AskText } from '@/components/ui/Ask'
import { ChatPickSheet } from '@/components/chat/ChatPickSheet'
import { sendableConversations } from '@/components/chat/forwardMessageUtils'
import { pickSections } from '@/lib/pick/pickSections'

const name = (chat: Parameters<typeof chatDisplayName>[0]) => chatDisplayName(chat, undefined)

/**
 * Before agents are imported, the person says where they go (owner 12-06/12-07): a new group named after the source, each
 * on its own in the sidebar, or — when they are in a group already — one of their groups, picked in the pick sheet
 * forwarding uses.
 */
export function ImportGroupPrompt({ source, count, onPick, onClose }: {
  source: string
  count: number
  /** null: on their own, each at the top of the sidebar. */
  onPick: (group: BirthGroup | null) => void
  onClose: () => void
}) {
  const { t } = useTranslation('main')
  const messaging = useTranslation('messaging').t
  const { user } = useAuth()
  const { chats, identitiesById, profilesById } = useChatStore('chats', 'identitiesById', 'profilesById')
  const [query, setQuery] = useState<string | null>(null)
  const [limit, setLimit] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const groups = sendableConversations(chats.filter((chat) => chat.kind === 'group'), { ownerId: user?.id, displayName: name, identitiesById, profilesById })

  async function createGroup() {
    if (busy || !user) return
    setBusy(true)
    setLimit(null)
    try {
      onPick({ chatId: (await chatService.createGroupChat(t('settings.dataImport.groupPick.newName', { source }), user.id, [])).chat_id, asTask: false })
    } catch (error) {
      const refusal = resourceLimitMessage(error)
      if (refusal) setLimit(refusal)
      else notify({ tier: 'error', title: t('settings.dataImport.groupPick.failed') })
      setBusy(false)
    }
  }

  /** Agents imported into a group that exists are asked about as new ones there (@@@invite-confirm). */
  async function pick(chatId: string) {
    if (busy) return
    setBusy(true)
    try {
      if (await confirmNewAgent(chatId)) return onPick({ chatId, asTask: false })
    } catch (error) {
      notify({ tier: 'error', title: messageForUser(error) })
    }
    setBusy(false)
  }

  if (query !== null) return (
    <ChatPickSheet title={t('settings.dataImport.groupPick.existingTitle')} testId="import-group-existing" zIndex="var(--z-settings-modal)"
      single sections={pickSections([{ id: 'groups', items: groups }], query)} selected={new Set()}
      onToggle={(chatId) => { void pick(chatId) }} query={query} onQuery={setQuery}
      placeholder={messaging('forward.searchChats')} empty={messaging('forward.noResults')} actionLabel="" onAction={() => {}}
      onClose={() => setQuery(null)} />
  )
  const title = t('settings.dataImport.groupPick.title', { count, source })
  return (
    <AskSheet onClose={onClose} title={title} testId="import-group-prompt" zIndex="var(--z-settings-modal)" stacked
      actions={<>
        <Button variant="primary" data-testid="import-group-new" disabled={busy} onClick={() => { void createGroup() }}>
          {t('settings.dataImport.groupPick.new')}
        </Button>
        <Button data-testid="import-group-alone" disabled={busy} onClick={() => onPick(null)}>{t('settings.dataImport.groupPick.alone')}</Button>
        {groups.length > 0 && <Button variant="ghost" data-testid="import-group-existing-open" disabled={busy}
          onClick={() => setQuery('')}>{t('settings.dataImport.groupPick.existing')}</Button>}
      </>}
    >
      <AskText>{t('settings.dataImport.groupPick.body')}</AskText>
      {limit && <div role="alert" className="text-[length:var(--font-caption)] text-[var(--danger-fg)]">{limit}</div>}
    </AskSheet>
  )
}
