import type { AgentDisplayStatus } from '@gugu/core/shared/types/chat'
import { useTranslation } from 'react-i18next'
import type { MentionCandidate } from '@/lib/mention'
import { useShownAgentStatus } from './useAgentsOnCloudComputer'

export function AgentMentionOptionLabel({
  member,
  status,
}: {
  member: MentionCandidate
  status?: AgentDisplayStatus
}) {
  const { t } = useTranslation('messaging')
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
        <span className="truncate">{member.name}</span>
        {member.type === 'agent' && member.ownerDisplayName ? (
          <span data-mention-owner className="min-w-[1em] flex-1 truncate text-right text-[length:var(--font-caption)] text-[var(--text-secondary)]">
            {t('message.agentOwner', { owner: member.ownerDisplayName })}
          </span>
        ) : null}
      </span>
      {offline || archived ? (
        <span data-agent-status-warning={archived ? 'archived' : 'offline'} style={{ fontSize: 'var(--font-caption)', color: 'var(--text-secondary)' }}>
          {t(archived ? 'agent.archivedWarning' : 'agent.offlineWarning', { name: member.name })}
        </span>
      ) : null}
    </span>
  )
}
