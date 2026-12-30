import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { serverNow } from '@gugu/core/shared/serverClock'
import { useReadContacts } from '@/hooks/useReadContacts'
import { confirmOwnedAgentsArchive, shortNameList } from '@/lib/archiveOwnedAgent'
import { recentChatActivity } from '@/lib/contactSearch'
import { notify } from '@/lib/notices'
import { ownedAgents } from '@/lib/ownedAgents'
import { retryOf, useReplica } from '@/lib/replica'
import { archiveCandidates } from '@/lib/usage/archiveCandidates'
import { resourceUsage } from '@/lib/usage/resources'
import { rendererLogger } from '@/lib/log'
import { useAuth } from '@/store/auth'
import { useChatStore } from '@/store/chatContext'
import { useContactsStore } from '@/store/contactsContext'
import { useDeviceSessions, usePhoneSessionDirectory } from '@renderer/lib/remote-sessions/session-directory'
import { ContactsAgentSectionState } from '../contacts/ContactsSectionState'
import { AwaitingNetwork } from '../connection/LinkDown'
import { ReadFailed } from '../ui/ReadFailed'
import { Unknown } from '../ui/Unknown'
import { Button } from '../ui/Button'
import './creation-capacity.css'

/** The same contacts, confirmation and archive operation as the address book, even for a single row. */
export function AgentArchiveList({ onArchived }: { onArchived?: () => void }) {
  const { t } = useTranslation('contacts')
  useReadContacts()
  const owned = useReplica(ownedAgents, [], { read: false })
  if (owned.state === 'unknown') return <AwaitingNetwork><Unknown className="h-7 w-full" /></AwaitingNetwork>
  if (owned.state === 'error' || owned.error) {
    return <ReadFailed kind="block" message={t('panel.agentsUnread')} onRetry={retryOf(owned)} />
  }
  return <ArchiveCandidates ids={owned.value} onArchived={onArchived} />
}

function ArchiveCandidates({ ids, onArchived }: { ids: readonly string[]; onArchived?: () => void }) {
  const { t } = useTranslation('contacts')
  const owner = useAuth().user?.id
  usePhoneSessionDirectory()
  const { contacts, contactsStatus, removeOwnedAgent } = useContactsStore()
  const { chats } = useChatStore('chats')
  const [busy, setBusy] = useState(false)
  const current = useMemo(() => new Set(ids), [ids])
  const activity = useMemo(() => recentChatActivity(chats), [chats])
  const rows = useDeviceSessions(live => archiveCandidates(contacts, owner, current, live, activity, serverNow()))
  const inactive = rows.filter(row => row.days !== null && row.days > 30)

  async function archive(selected: typeof rows) {
    setBusy(true)
    try {
      const result = await confirmOwnedAgentsArchive(selected.map(({ id, name }) => ({ id, name })), removeOwnedAgent)
      if (!result) return
      if (result.failed.length) {
        for (const { error } of result.failed) rendererLogger('usage/AgentArchiveList').error({ error }, 'archive failed')
        notify({ tier: 'error', title: t('creationLimit.archivePartial', { archived: result.archived.length, count: selected.length }),
          description: shortNameList(result.failed.map(({ agent }) => agent.name)).join('\n') })
      }
      if (result.archived.length) {
        onArchived?.()
        await resourceUsage.refresh(null)
      }
    } catch (error) {
      rendererLogger('usage/AgentArchiveList').error({ error }, 'archive selection failed')
      notify({ tier: 'error', title: t('creationLimit.archiveFailed') })
    } finally {
      setBusy(false)
    }
  }

  if (contactsStatus !== 'ready' || !rows.length) return <ContactsAgentSectionState isEmpty={!rows.length} />
  return <ul className="gg-archive-candidates" data-testid="archive-candidates" aria-busy={busy}>
    {inactive.length > 0 && <li>
      <span><small>{t('creationLimit.inactive', { amount: inactive.length })}</small></span>
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => void archive(inactive)} data-testid="archive-inactive">
        {t('creationLimit.archiveAll')}
      </Button>
    </li>}
    {rows.map(row => <li key={row.id}>
      <span title={row.name}>{row.name}</span>
      {row.days !== null && <small>{row.days ? t('creationLimit.lastUsed', { days: row.days }) : t('creationLimit.today')}</small>}
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => void archive([row])} data-testid="archive-one">
        {t('panel.archiveSelected')}
      </Button>
    </li>)}
  </ul>
}
