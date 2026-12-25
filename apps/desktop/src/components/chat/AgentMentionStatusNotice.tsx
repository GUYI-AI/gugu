import type { AgentDisplayStatus } from '@gugu/core/shared/types/chat'
import { useTranslation } from 'react-i18next'
import type { MentionCandidate } from '@/lib/mention'
import { useShownAgentStatus } from './useAgentsOnCloudComputer'
import { useShownGroupBot } from './useGroupBots'
import { Chip } from '../ui/Chip'
import { groupBotMentionHint } from '../../lib/groups/groupBots'
import { shownAs } from '../../lib/contactDisplayName'

export function AgentMentionOptionLabel({
  chatId,
  member,
  status,
}: {
  chatId: string | null | undefined
  member: MentionCandidate
  status?: AgentDisplayStatus
}) {
  const { t } = useTranslation('messaging')
  // gugu-dev#2745 A group bot: 「机器人」 by its name, and a line when it is off, never came, or has not come for an hour.
  const bot = useShownGroupBot(member.type === 'agent' ? chatId : null, member.id)
  const botHint = bot ? groupBotMentionHint(t, bot, Date.now()) : null
  // #7199 住在收回着的云端宿主上的 agent 读数是离线,但消息照收、有事宿主自己醒 —— ❌ 说它不在线 / 在休息(owner 10-17)。
  const shownStatus = useShownAgentStatus().status(member.id, status)
  const offline = member.type === 'agent' && shownStatus === 'offline'
  const archived = member.type === 'agent' && shownStatus === 'archived'
  return (
    <span style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 2 }}>
      {/* Whose agent it is is the row's muted second fact, right-aligned at its end where a person's role is, and it gives
          way to a long name: ❌ glued to the name in brackets (UI-154), ❌ right after the name while a person's role sits
          at the end, ❌ holding half the row while the name is cut. */}
      <span style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 }}>
        <span className="truncate">{shownAs(member.name, member.alias)}</span>
        {bot ? <Chip appearance="filled" className="shrink-0" data-mention-bot-tag="true">{t('message.botTag')}</Chip> : null}
        {member.type === 'agent' && member.ownerDisplayName ? (
          <span data-mention-owner className="min-w-[1em] flex-1 truncate text-right text-[length:var(--font-caption)] text-[var(--menu-icon)]">
            {t('message.agentOwner', { owner: member.ownerDisplayName })}
          </span>
        ) : null}
      </span>
      {botHint ? (
        <span data-agent-status-warning="bot" className="text-[length:var(--font-caption)] text-[var(--text-secondary)]">{botHint}</span>
      ) : !bot && (offline || archived) ? (
        <span data-agent-status-warning={archived ? 'archived' : 'offline'} style={{ fontSize: 'var(--font-caption)', color: 'var(--text-secondary)' }}>
          {t(archived ? 'agent.archivedWarning' : 'agent.offlineWarning', { name: shownAs(member.name, member.alias) })}
        </span>
      ) : null}
    </span>
  )
}
