import { useTranslation } from 'react-i18next'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { Tag } from '@/lib/icons'
import { useAuth } from '../../store/auth'
import { useChatStore } from '../../store/chatContext'
import { updateDisplayAlias } from '../../lib/displayOverrides'
import { AliasInput } from '../contacts/AliasInput'
import { DetailsRow } from '../details/DetailsParts'
import { SettingsNavRow } from './groupSettingsUi'

/** My private alias for a group: the same field a person's or an agent's card has, as a row of the group's details. */
export function GroupAliasRow({ chat, mobile = false }: { chat: ChatItem; mobile?: boolean }) {
  const { t } = useTranslation('contacts')
  const { user } = useAuth()
  const { patchChat } = useChatStore('patchChat')
  const save = async (alias: string) => {
    if (!user) throw new Error('An authenticated account is required')
    await updateDisplayAlias(user.id, { kind: 'group', id: chat.id }, alias)
    patchChat(chat.id, { alias: alias || null })
  }
  // key: a draft never carries over to the next group.
  const input = <AliasInput key={chat.id} data-testid="group-alias-input" aria-label={t('profile.alias')} alias={chat.alias} onSave={save}
    className={`min-w-0 max-w-full rounded-[var(--radius-document)] border border-[var(--border-subtle)] bg-transparent px-2 text-end text-[var(--fg)] outline-none [font-family:inherit] placeholder:text-[var(--muted-fg)] focus:border-[var(--border-strong)] aria-invalid:border-[var(--danger)] ${mobile ? 'h-6 w-[160px] text-[length:var(--font-body)]' : 'h-7 w-[180px] text-[length:var(--font-caption)]'}`} />
  return mobile
    ? <SettingsNavRow title={t('profile.alias')} testId="group-alias-row" value={input} />
    : <DetailsRow icon={<Tag />} label={t('profile.alias')} testId="group-alias-row" end={input} />
}
