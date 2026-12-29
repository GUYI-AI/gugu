import { useContactAliases } from '../../hooks/useContactAliases'
import { shownAs } from '../../lib/contactDisplayName'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/cn'
import { Avatar } from '../Avatar'
import { Button } from '../ui/Button'
import { useChatStore } from '../../store/chatContext'
import { GROUP_WEBHOOK_TARGET_MAX, type WebhookMember } from '../../lib/groups/groupWebhooks'
import { IntegrationLink } from './IntegrationDetails'
import { ChatPickSheet } from './ChatPickSheet'
import { personPickRow } from './forwardMessageUtils'
import { pickSections } from '@/lib/pick/pickSections'

// #3934 Webhook 的「指向」(owner 11-26 21:28):建时设、存在 Webhook 上,可选;调地址的一方改不了。
// 只能选这个对话(群或话题)现在的成员(人或 agent),最多 20 位;已退出的指向灰着标「已退出」,全退了发来的消息会被拒收(409)。

const captionClass = 'text-[length:var(--font-caption)] leading-[var(--lh-caption)] text-[var(--muted-fg)]'

/** Who a webhook points at, picked from the chat's current members as every pick is (ChatPickSheet); picking stops at GROUP_WEBHOOK_TARGET_MAX. */
export function WebhookTargetSheet({ members, initial, actionLabel, busy = false, error, onSave, onClose }: {
  members: readonly WebhookMember[]
  initial: readonly string[]
  actionLabel: string
  busy?: boolean
  error?: string | null
  onSave: (ids: string[]) => void
  onClose: () => void
}) {
  const { t } = useTranslation('messaging')
  const { identitiesById } = useChatStore('identitiesById')
  const [picked, setPicked] = useState<string[]>([...initial])
  const [query, setQuery] = useState('')
  const full = picked.length >= GROUP_WEBHOOK_TARGET_MAX
  const aliases = useContactAliases()
  const rows = members.map((member) => {
    const own = identitiesById[member.id]?.display_name ?? ''
    return { ...personPickRow({ id: member.id, name: shownAs(own, aliases[member.id]), avatar: identitiesById[member.id]?.avatar, isAgent: member.type === 'agent' }), also: [own] }
  })
  const toggle = (id: string) => setPicked((ids) => ids.includes(id) ? ids.filter((entry) => entry !== id) : ids.length >= GROUP_WEBHOOK_TARGET_MAX ? ids : [...ids, id])
  return (
    <ChatPickSheet title={t('group.webhooks.targetsTitle')} testId="group-webhook-targets-picker" onClose={() => { if (!busy) onClose() }}
      above={<p className={cn('!m-0', captionClass)}>{t('group.webhooks.targetsBody', { max: GROUP_WEBHOOK_TARGET_MAX })} {t('group.webhooks.targetsHint')}</p>}
      sections={pickSections([{ id: 'members', items: rows }], query)} selected={new Set(picked)} onToggle={toggle} query={query} onQuery={setQuery} placeholder={t('group.memberList.search')}
      empty={query ? t('group.memberList.noMatches', { query }) : t('group.webhooks.targetsNone')}
      picked={full ? t('group.webhooks.targetsLimit', { max: GROUP_WEBHOOK_TARGET_MAX }) : t('group.webhooks.targetsPicked', { count: picked.length, max: GROUP_WEBHOOK_TARGET_MAX })}
      actionLabel={actionLabel} actionDisabled={busy} onAction={() => onSave(picked)} error={error} />
  )
}

/** Who a webhook's messages point at (on its page, or while it is created), with the way to change it. */
export function WebhookTargetsSummary({ ids, members, onEdit, compact }: { compact?: boolean; ids: readonly string[]; members: readonly WebhookMember[]; onEdit: () => void }) {
  const { t } = useTranslation('messaging')
  const { identitiesById } = useChatStore('identitiesById')
  const aliases = useContactAliases()
  const present = new Set(members.map((member) => member.id))
  const allLeft = ids.length > 0 && ids.every((id) => !present.has(id))
  const warning = allLeft && <div role="alert" className={cn(captionClass, 'pb-2 text-[var(--danger-fg)]')}>{t('group.webhooks.targetsAllLeft')}</div>
  if (compact) return (
    <div data-testid="group-webhook-targets">
      <IntegrationLink label={t('group.webhooks.notify')} testId="group-webhook-targets-edit" onClick={onEdit}>
        <span className={cn(captionClass, 'min-w-0 flex-1 text-start font-normal [overflow-wrap:anywhere]')}>
          {!ids.length && t('group.webhooks.targetsNone')}
          {ids.map((id, index) => (
            <span key={id} data-webhook-target={id} data-left={!present.has(id) || undefined}>
              {index > 0 && t('group.webhooks.recipientSeparator')}
              {shownAs(identitiesById[id]?.display_name ?? '', aliases[id])}
              {!present.has(id) && <> ({t('group.webhooks.targetLeft')})</>}
            </span>
          ))}
        </span>
      </IntegrationLink>
      {warning}
    </div>
  )
  return (
    <div data-testid="group-webhook-targets">
      <div className="flex items-start gap-3 py-2">
        <div className="min-w-0 flex-1">
          {ids.length === 0 ? (
            <div className="font-medium">{t('group.webhooks.targetsNone')}</div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {ids.map((id) => {
                const identity = identitiesById[id]
                const left = !present.has(id)
                return (
                  <span key={id} data-webhook-target={id} data-left={left || undefined}
                    className={cn('inline-flex min-w-0 max-w-full items-center gap-2 rounded-full bg-[var(--bubble-own)] py-1 pl-1 pr-3', left && 'opacity-60')}>
                    <Avatar name={identity?.display_name ?? ''} avatarUrl={identity?.avatar ?? null} seed={id} size="xs" isAgent={identity ? identity.type === 'agent' : undefined} />
                    <span className="truncate">{shownAs(identity?.display_name ?? '', aliases[id])}</span>
                    {left ? <span className={captionClass}>{t('group.webhooks.targetLeft')}</span> : null}
                  </span>
                )
              })}
            </div>
          )}
        </div>
        <Button variant="secondary" size="sm" data-testid="group-webhook-targets-edit" onClick={onEdit}>{t('group.webhooks.targetsEdit')}</Button>
      </div>
      {warning}
      <div className={captionClass}>{t('group.webhooks.targetsHint')}</div>
    </div>
  )
}
