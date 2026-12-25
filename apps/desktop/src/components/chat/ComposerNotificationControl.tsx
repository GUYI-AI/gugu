import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { useCallback, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Avatar } from '@/components/Avatar'
import { Button } from '@/components/ui/Button'
import { Popover } from '@/components/ui/Popover'
import { menuButtonRowClassName, menuSurfaceClassName } from '@/components/ui/Menu'
import { Tooltip } from '@/components/ui/Tooltip'
import { useDevicePreferences } from '@/lib/devicePreferences'
import { markComposerNotificationIntroSeen, useComposerNotificationIntroSeen } from '../../lib/messages/composerNotificationIntro'
import { shownAs } from '../../lib/contactDisplayName'
import { useContactAliases } from '../../hooks/useContactAliases'
import type { ComposerNotification, NotificationMember } from './composerNotificationModel'
import './composer-notification.css'

function Face({ member, size = 20 }: { member: NotificationMember; size?: number }) {
  return <Avatar name={member.name} seed={member.id} avatarUrl={member.avatar} isAgent={member.type === 'agent'} size={size} />
}

export function ComposerNotificationControl({ preview, status, coming, userId, mentionMenuOpen, phone, onMention }: {
  preview: ComposerNotification | null; status: 'pending' | 'error' | null
  /** The phone's line is being looked up, for a draft that names its recipients or for an open one. */
  coming: 'directed' | 'open' | null; userId: string | null | undefined; mentionMenuOpen: boolean; phone?: boolean; onMention: (member: NotificationMember) => void
}) {
  const { t } = useTranslation('messaging')
  const prefs = useDevicePreferences()
  const [open, setOpen] = useState(false)
  const introSeen = useComposerNotificationIntroSeen(userId)
  const anchor = useRef<HTMLDivElement>(null)
  // On a phone the line is a capsule in the composer's key row; the composer makes room for that row while it shows.
  // @@@phone-notice-mark - the composer is marked from here, not matched with `:has(.composer-notification)`: the key row
  // (composer-phone-chat-tools) is not inside the capsule's subtree, so only a :has on an ancestor could reach it, and
  // check-css-parses forbids that (has-off-subject). Whether to show the line is known only here, below the composer.
  // The mark follows this node: a new node moves it, an unmounted one takes it away.
  const marked = useRef<Element | null>(null)
  const place = useCallback((node: HTMLDivElement | null) => {
    anchor.current = node
    marked.current?.removeAttribute('data-phone-notice')
    marked.current = phone && node ? node.closest('[data-slot="composer"]') : null
    marked.current?.setAttribute('data-phone-notice', '')
  }, [phone])
  const copy = (key: string, values?: Record<string, string | number>) => t('composer.notification.' + key, values)
  const aliases = useContactAliases()
  const nameOf = (member: NotificationMember) => shownAs(member.name, aliases[member.id])
  const role = (member: NotificationMember) => copy(member.type === 'human' ? 'human' : member.role)
  // The phone says nothing for the moment of the lookup, but holds the line's row: the card rises once, with the first
  // character, and stays up while a change of recipients is looked up, however long that takes.
  if (phone && status === 'pending') return coming && prefs.composerMentionHint && (prefs.composerListeningHint || coming === 'directed')
    ? <div className="composer-notification" data-slot="composer-notification" ref={place} data-testid="composer-notification-pending" /> : null
  if (status) return prefs.composerListeningHint || prefs.composerMentionHint
    ? <div className="composer-notification" data-slot="composer-notification" ref={place} role="status" data-testid="composer-notification-status">
      <span className="composer-notification-label composer-notification-status">{copy(status)}</span>
    </div> : null
  if (!preview || !(preview.kind === 'listening' ? prefs.composerListeningHint : prefs.composerMentionHint)) return null
  const { kind, recipients, active, agents } = preview
  const intro = kind === 'listening' && !introSeen && !open
  const filteredEveryone = kind === 'everyone' && !preview.everyoneAccepted
  const toldAgents = recipients.filter(member => member.type === 'agent').length
  const label = kind === 'everyone' ? !filteredEveryone ? copy('everyone') : toldAgents ? copy('listening', { count: toldAgents }) : copy('noAgents')
    : kind === 'passive' ? copy(phone || preview.blockedCount > 0 ? 'noAgents' : 'passive')
    : kind === 'listening' ? copy('listening', { count: recipients.length }) : recipients.length === 1
      ? copy('one', { name: nameOf(recipients[0]) }) : copy(kind, { count: recipients.length })
  const title = kind === 'passive' ? copy(!agents.length ? 'noAgentsTitle' : preview.rawActiveCount ? 'filteredPassiveTitle' : 'passiveTitle')
    : kind === 'everyone' ? !filteredEveryone ? copy('everyoneTitle') : toldAgents ? copy('filteredEveryoneTitle', { count: toldAgents }) : copy('noAgentsTitle')
    : copy(kind === 'listening' ? 'listeningTitle' : kind === 'mentions' ? 'mentionsTitle' : 'directedTitle', { count: recipients.length })
  const rows = kind === 'passive' ? agents : recipients
  const seen = () => { if (userId && !introSeen) markComposerNotificationIntroSeen(userId) }
  const mention = (member: NotificationMember) => { setOpen(false); seen(); onMention(member) }
  const row = (member: NotificationMember) => <div role="listitem" key={member.id}>
    <ButtonPrimitive className={`${menuButtonRowClassName} composer-notification-row`} aria-label={copy('one', { name: nameOf(member) })}
      onClick={() => mention(member)}><Face member={member} /><span className="composer-notification-name">{nameOf(member)}</span>
      <span className="composer-notification-role">{role(member)}</span><span className="composer-notification-at" aria-hidden="true">@</span></ButtonPrimitive>
  </div>
  return <div className="composer-notification" data-slot="composer-notification" ref={place} data-testid="composer-notification" data-kind={kind}>
    <Popover.Root open={open} onOpenChange={setOpen} modal={false}>
      {recipients.length > 0 && kind !== 'everyone' && <div className="composer-notification-stack" aria-label={title}>
        {recipients.slice(0, 5).map((member, index) => <Tooltip.Root key={member.id}>
          <Tooltip.Trigger render={<Button type="button" variant="ghost" className="composer-notification-avatar" data-order={index}
            aria-label={copy('one', { name: nameOf(member) })} onClick={() => mention(member)}><Face member={member} /></Button>} />
          <Tooltip.Portal><Tooltip.Positioner side="top" sideOffset={8}><Tooltip.Popup className="composer-notification-tooltip">
            <strong>{nameOf(member)}</strong><span>{role(member)}</span><small>{copy('mentionPerson')}</small>
          </Tooltip.Popup></Tooltip.Positioner></Tooltip.Portal>
        </Tooltip.Root>)}
        {[3, 5].map(limit => recipients.length > limit && <Tooltip.Root key={limit}>
          <Tooltip.Trigger render={<Popover.Trigger className="composer-notification-more" data-limit={limit}>
            +{recipients.length - limit}
          </Popover.Trigger>} />
          <Tooltip.Portal><Tooltip.Positioner side="top" sideOffset={8}><Tooltip.Popup className="composer-notification-tooltip">
            <strong>{copy('more', { count: recipients.length - limit })}</strong>
            {recipients.slice(limit).map(member => <span className="composer-notification-overflow-name" key={member.id}><Face member={member} size={16} />{nameOf(member)}</span>)}
            <small>{copy('showAll')}</small>
          </Tooltip.Popup></Tooltip.Positioner></Tooltip.Portal>
        </Tooltip.Root>)}
      </div>}
      <Popover.Trigger render={<Button type="button" variant="ghost" className="composer-notification-label" title={label}>{label}</Button>} />
      <Popover.Portal><Popover.Positioner side="top" align="end" sideOffset={12} collisionPadding={12}>
        <Popover.Popup className={`${menuSurfaceClassName} composer-notification-popup`} finalFocus={false} aria-label={title} data-testid="composer-notification-list">
          <Popover.Title className="composer-notification-heading">{title}</Popover.Title>
          <div role="list" className="composer-notification-list">{(filteredEveryone ? rows.filter(member => member.type === 'agent') : rows).map(row)}</div>
          {kind !== 'listening' && kind !== 'passive' && kind !== 'everyone' && <p className="composer-notification-footer">{active.length
            ? copy('withoutMentions', { count: active.length }) : copy('withoutActive')}</p>}
        </Popover.Popup>
      </Popover.Positioner></Popover.Portal>
    </Popover.Root>
    {!mentionMenuOpen && <Popover.Root open={intro} onOpenChange={next => { if (!next) seen() }} modal={false}>
      <Popover.Portal><Popover.Positioner anchor={anchor} side="top" align="end" sideOffset={14} collisionPadding={12}>
        <Popover.Popup className="composer-notification-intro" initialFocus={false} finalFocus={false} aria-label={copy('introTitle')} data-testid="composer-notification-intro">
          <Popover.Title className="composer-notification-intro-title">{copy('introTitle')}</Popover.Title>
          <div className="composer-notification-diagram" aria-hidden="true">
            <span className="composer-notification-diagram-message">{copy('introMessage')}</span>
            <svg viewBox="0 0 24 100" preserveAspectRatio="none"><path d="M0 50 C12 50 12 25 24 25" /><path className="composer-notification-diagram-dashed" d="M0 50 C12 50 12 75 24 75" /></svg>
            <div className="composer-notification-diagram-active"><span>{copy('introActive')}</span><div>{active.slice(0, 4).map(member => <Face key={member.id} member={member} />)}</div></div>
            <div className="composer-notification-diagram-other"><span>{copy('introOthers')}</span><div>{agents.filter(member => !active.some(item => item.id === member.id)).slice(0, 2).map(member => <Face key={member.id} member={member} />)}</div></div>
          </div>
          <Popover.Description className="composer-notification-description">{copy('introText')}</Popover.Description>
          <div className="composer-notification-intro-actions"><Button type="button" size="sm" onClick={seen}>{copy('understood')}</Button></div>
        </Popover.Popup>
      </Popover.Positioner></Popover.Portal>
    </Popover.Root>}
  </div>
}
