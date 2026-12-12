/**
 * 分享 Agent:选好友 → 给每位好友发入群邀请(#6524,与 MCP contact_friend 同一条链)。
 * 通讯录卡片、成员资料卡、联系人详情、Agent 设置的「分享」都打开这一个弹层;选人用 ChatPickSheet。
 */
import { useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { resolveOrLoud } from '@gugu/core/shared/resolveOrLoud'
import type { ContactGroupChat, ContactUser } from '@gugu/core/shared/types/contacts'
import { describeAgentShare, shareAgentWithFriends } from '../../lib/agentShare'
import { displayName } from '../../lib/contactsListSort'
import { useReadContacts } from '../../hooks/useReadContacts'
import { useAuth } from '../../store/auth'
import { useContactsStore } from '../../store/contactsContext'
import { ChatPickSheet } from '../chat/ChatPickSheet'
import { personPickRow } from '../chat/forwardMessageUtils'
import { pickSections } from '@/lib/pick/pickSections'
import { useToast } from '../toastContext'
import { AwaitingNetwork } from '@/components/connection/LinkDown'

export function ShareAgentModal({
  agent,
  contacts,
  onClose,
  onOpenGroupChat,
}: {
  agent: ContactUser
  contacts: ContactUser[]
  onClose: () => void
  onOpenGroupChat?: (group: ContactGroupChat) => void
}) {
  const { t, i18n } = useTranslation('contacts')
  const { user } = useAuth()
  useReadContacts()
  const { contactsStatus } = useContactsStore()
  const { toast } = useToast()
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const needle = query.trim().toLowerCase()
  const rows = useMemo(() => contacts
    .filter((contact) => !needle || [displayName(contact), contact.display_name, contact.alias ?? '', contact.email ?? ''].join(' ').toLowerCase().includes(needle))
    .map((contact) => personPickRow({ id: contact.id, name: displayName(contact), avatar: contact.avatar, hint: contact.email || undefined })),
  [contacts, needle])

  const toggle = (id: string) => setSelected((prev) => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })

  const confirm = useCallback(async () => {
    if (!user || selected.size === 0) return
    setBusy(true)
    setError(null)
    try {
      const outcomes = await shareAgentWithFriends(
        agent.id,
        Array.from(selected),
        t('inviteAgent.invitationNote', { owner: user.nickname, agent: agent.display_name })
      )
      const nameOf = (id: string) => {
        const contact = contacts.find((item) => item.id === id)
        return resolveOrLoud(contact ? displayName(contact) : null, `share-agent friend name ${id}`)
      }
      const report = describeAgentShare(outcomes, nameOf, t, i18n.language)
      for (const line of report.done) toast(line, 'success')
      if (report.problem) {
        // 成了的、拒绝过的移出选中，只留失败的等重试。
        setSelected(new Set(report.retryIds))
        setError(report.problem)
        return
      }
      if (report.openGroup) {
        onOpenGroupChat?.({
          id: report.openGroup.id,
          kind: 'group',
          name: report.openGroup.name,
          avatar_url: null,
          is_muted: false
        })
      }
      onClose()
    } finally {
      setBusy(false)
    }
  }, [agent.display_name, agent.id, contacts, i18n.language, onClose, onOpenGroupChat, selected, t, toast, user])

  return (
    <ChatPickSheet
      title={t('inviteAgent.title', { name: agent.display_name })}
      testId="share-agent-picker"
      onClose={() => { if (!busy) onClose() }}
      sections={pickSections([{ id: 'contacts', items: rows }])}
      selected={selected}
      onToggle={toggle}
      query={query}
      onQuery={setQuery}
      placeholder={t('inviteAgent.searchPlaceholder')}
      empty={contactsStatus === 'loading' ? <AwaitingNetwork>{t('common.loading')}</AwaitingNetwork> : t(contactsStatus === 'error' ? 'common.loadFailed' : contacts.length === 0 ? 'inviteAgent.empty' : 'inviteAgent.noResults')}
      picked={t('inviteAgent.selectedCount', { count: selected.size })}
      actionLabel={busy ? t('inviteAgent.processing') : t('inviteAgent.invite')}
      actionDisabled={busy || selected.size === 0}
      onAction={() => void confirm()}
      error={error}
    />
  )
}
