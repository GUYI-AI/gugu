import { PhoneBottomSheetHeader } from '@/mobile/PhoneBottomSheetHeader'
import { messageForUser } from '@/lib/userFacingError'
import { useCallback, useMemo, useState, type ComponentProps, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ChatItem, MessageItem } from '@gugu/core/shared/types/chat'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { chatAvatar, forwardPreview, PERSON_ROW, sendableConversations, sendablePeople } from './forwardMessageUtils'
import { pickSections, type PickItem, type PickSection } from '@/lib/pick/pickSections'
import { conversationSections, useOrderAtOpen } from '@/lib/pick/sources'
import { useSessionMessages, type SessionTranslate } from '@renderer/localization/use-session-messages'
import { chatDisplayName, createOptimisticDmChat } from '@gugu/core/shared/ui/chatModels'
import { ForwardMany } from './ForwardMany'
import { ChatPickSheet } from './ChatPickSheet'
import { useChatStore } from '../../store/chatContext'
import { useReadContacts } from '../../hooks/useReadContacts'
import { useContactsStore, type ContactsLoadStatus } from '../../store/contactsContext'
import { useAuth } from '../../store/auth'
import { useNativeAgentChats } from '../../hooks/useNativeAgentChats'
import { useMobileShell } from '../../hooks/useMobileShell'
import { ShareToAppsRow } from '../share/ShareToAppsRow'
import { Avatar } from '../Avatar'
import { Button } from '../ui/Button'
import { Sheet } from '../ui/Sheet'
import { cn } from '@/lib/cn'
import { TopicMark } from './TopicMark'
import { MessageSquare } from '@/lib/icons'
import { ForwardNoteEditor } from './ForwardNoteEditor'
import { InRequestWindow } from '../InRequestWindow'
import type { ForwardNote } from './forwardToChats'
import { useResolveTargets } from './useResolveTargets'
import { useRetiredAssistantId } from '../../lib/retiredAssistant'
import { AwaitingNetwork } from '@/components/connection/LinkDown'

interface ForwardMessageDialogProps {
  // @@@multi-select (#988) - one or many messages to forward. Single-forward passes [msg];
  // batch (multi-select) passes the selected list. The caller (handleForwardTo) fans out
  // messages × targetChatIds, so this dialog only needs them for the preview.
  messages?: MessageItem[]
  /** Forwarding something other than messages (words from a task, files, an App package): what goes, as plain text, one
   * line per piece in reading order; the page shows the last line and 「详情」 shows all. */
  preview?: string
  singleTitle?: string
  topRow?: ReactNode
  chats: readonly ChatItem[]
  /** Friends and own agents: those with no conversation in the list are offered under 「联系人」. */
  contacts?: readonly ContactUser[]
  /** Until the contacts are read, a search that finds nobody has not looked at them. */
  contactsStatus?: ContactsLoadStatus
  ownerId?: string
  /** Source chat — excluded from the target list. */
  sourceChatId: string
  /**
   * Forward into every chat picked, with the forwarder's note (may be empty). Rejects to surface an error. `sent` names each
   * chat once it has its copy: it leaves the pick, so sending again after a failure part-way only reaches the rest.
   */
  onForward: (targetChatIds: string[], note: ForwardNote, sent: (chatId: string) => void) => Promise<void>
  onClose: () => void
}

/** Pick recipients, then confirm the content and note. The note enables mentions for a single chat. */
export function ForwardMessageDialog({ messages = [], preview: subject, topRow, singleTitle, chats, contacts = [], contactsStatus = 'ready', ownerId, sourceChatId, onForward, onClose }: ForwardMessageDialogProps) {
  const { t } = useTranslation('messaging')
  const { t: contactLabel } = useTranslation('contacts')
  const { translate } = useSessionMessages()
  const mobile = useMobileShell()
  const { profilesById, ...store } = useChatStore('identitiesById', 'profilesById')
  const identitiesById: Parameters<typeof chatAvatar>[2] = store.identitiesById
  const [several, setSeveral] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [confirming, setConfirming] = useState(false)
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const resolve = useResolveTargets()

  const pick = useCallback((id: string) => {
    if (!several) {
      setSelected(new Set([id]))
      setConfirming(true)
      return
    }
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [several])

  const untick = useCallback((id: string) => {
    setSelected(prev => new Set([...prev].filter(target => target !== id)))
  }, [])

  // @@@5856 转发目标的名字:场所(群 + 话题)用自己的名字,dm 用对端。
  // 写死 kind === 'group' 的后果有两层:话题在列表里是**一行空白**,而且 forwardableChats 用同一个
  // 函数做搜索匹配 ⇒ 按名字**永远搜不到话题**。spec「跨线引用留痕」的出处那一半做了,目的地这一半选不中。
  const forwardTargetName = useCallback(
    (chat: ChatItem) => chatDisplayName(chat, identitiesById[chat.peer_user_id ?? '']?.display_name),
    [identitiesById],
  )
  const retiredAssistantId = useRetiredAssistantId()
  const typed = query.trim() !== ''
  const source = chats.find((chat) => chat.id === sourceChatId)
  // 「当前群」: the group the words come from, or the one their topic belongs to.
  const here = source?.kind === 'topic' ? chats.find((chat) => chat.id === source.source_chat_id) : source?.kind === 'group' ? source : undefined
  const conversations = useOrderAtOpen(useMemo(
    () => sendableConversations(chats, { ownerId, sourceChatId, empty: !!singleTitle || typed, displayName: forwardTargetName, identitiesById, profilesById, retiredAssistantId }),
    [chats, ownerId, sourceChatId, singleTitle, typed, forwardTargetName, identitiesById, profilesById, retiredAssistantId],
  ))
  // The source's peer is no one to forward to: their private chat is where the words come from.
  const people = useMemo(() => sendablePeople(contacts.filter((contact) => source?.kind !== 'dm' || contact.id !== source.peer_user_id), { ownerId, profilesById, retiredAssistantId }),
    [contacts, source, ownerId, profilesById, retiredAssistantId])
  const phoneForward = isPhoneForward(mobile, singleTitle)
  const sections = forwardSections(singleTitle, conversations, people, here, typed, translate, forwardTargetName, contactLabel('panel.contactSectionTitle'))
  const topicContext = { active: phoneForward, chats, name: forwardTargetName, identities: identitiesById }
  const content = (() => {
    const labels = { attachment: t('forward.preview.attachment'), card: t('forward.preview.card'), empty: t('forward.preview.empty') }
    const said = (message: MessageItem) => `${identitiesById[message.sender_user_id ?? '']?.display_name ?? ''}：${forwardPreview(message, labels)}`
    const detail = subject ?? messages.map(said).join('\n')
    if (!detail) return null
    const line = subject !== undefined ? subject.split('\n').at(-1) ?? '' : messages.length > 1 ? t('forward.batchPreview', { count: messages.length }) : said(messages[0]!)
    return { line, detail }
  })()
  if (!content) return null

  const back = () => {
    setConfirming(false)
    if (!several) setSelected(new Set())
  }
  // Someone with no conversation yet: drawn as the private chat that sending opens (useResolveTargets).
  const opened = people.filter((person) => selected.has(person.id)).map((person) => ({ ...createOptimisticDmChat(person.id, person.id.slice(PERSON_ROW.length)), peer_alias: person.name }))
  const targets = [...chats.filter((chat) => selected.has(chat.id)), ...opened]
  // A person picked is written to once their private chat is known: `sent` hears its chat id, the pick holds the person.
  const send = async (note: ForwardNote) => {
    const chatIds = await resolve(targets.map((chat) => chat.id))
    const rowOf = new Map(chatIds.map((chatId, index) => [chatId, targets[index]!.id]))
    await onForward(chatIds, note, (chatId) => untick(rowOf.get(chatId) ?? chatId))
  }

  const showConfirmation = confirming && targets.length > 0
  const sheet = {
    title: singleTitle ?? t('forward.title'), mobileLeadingTitle: !singleTitle, mobileForward: phoneForward, onClose, testId: 'forward-message-dialog',
    onMore: (id: string) => setExpanded((open) => new Set([...open, id])),
    single: !several, selected, onToggle: pick, query, onQuery: setQuery,
    placeholder: t('forward.searchChats'),
    empty: contactsStatus === 'loading' ? <AwaitingNetwork>{t('contacts:common.loading')}</AwaitingNetwork> : contactsStatus === 'error' ? t('contacts:common.loadFailed') : chats.length + contacts.length <= 1 ? t('forward.noTargets') : t('forward.noResults'),
    top: topRow ?? <ShareToAppsRow phoneForward={phoneForward} messages={messages} onClose={onClose} />,
    headerAction: !singleTitle && (
      <Button variant={several ? 'primary' : 'secondary'} size="sm" aria-pressed={several} data-testid="forward-several"
        onClick={() => { setSeveral((on) => !on); setSelected(new Set()) }}>
        {t('forward.several')}
      </Button>
    ),
    picked: t('forward.selected', { count: selected.size }), actionLabel: t('forward.next'),
    onAction: () => setConfirming(true), actionDisabled: selected.size === 0,
  }
  return <>
    {several && !mobile
      ? <ForwardMany sheet={sheet} sections={sections} expanded={expanded} chats={chats} contacts={contacts}
          ownerId={ownerId} retiredAssistantId={retiredAssistantId} identities={identitiesById} />
      : !(singleTitle && showConfirmation) && <ChatPickSheet {...sheet} sections={pickSections(withPhoneTopicParents(sections, topicContext), query, expanded)} />}
    {showConfirmation && (
      <ForwardConfirm showAll={!!singleTitle} targets={targets} name={forwardTargetName} line={content.line} detail={content.detail}
        onBack={back} onSend={send} onDone={onClose} />
    )}
  </>
}

function isPhoneForward(mobile: boolean, singleTitle: string | undefined) {
  return mobile && !singleTitle
}

function forwardSections(
  singleTitle: string | undefined,
  conversations: readonly PickItem[],
  people: readonly PickItem[],
  here: ChatItem | undefined,
  typed: boolean,
  translate: SessionTranslate,
  name: (chat: ChatItem) => string,
  peopleTitle: string,
): PickSection<PickItem>[] {
  if (singleTitle) return [{ id: 'chats', items: conversations }]
  return [
    ...conversationSections(conversations, here ? { id: here.id, name: name(here) } : null, typed, translate),
    { id: 'people', title: peopleTitle, items: people },
  ]
}

function withPhoneTopicParents(
  sections: readonly PickSection<PickItem>[],
  { active, chats, name, identities }: {
    active: boolean
    chats: readonly ChatItem[]
    name: (chat: ChatItem) => string
    identities: Parameters<typeof chatAvatar>[2]
  },
): readonly PickSection<PickItem>[] {
  if (!active) return sections
  const byId = new Map(chats.map((chat) => [chat.id, chat]))
  return sections.map(section => ({ ...section, items: section.items.map(item => {
    const parent = item.parentId ? byId.get(item.parentId) : undefined
    if (!parent) return item
    const label = name(parent)
    const avatar = chatAvatar(parent, label, identities)
    if (!avatar) return item
    return { ...item, hint: label, face: size => <Avatar {...avatar} size={size === 'md' ? 36 : size} /> }
  }) }))
}

/** The second step: to whom, what, the note; 取消 goes back to the pick, 发送 forwards. */
function ForwardConfirm({ targets, name, line, detail, onBack, onSend, onDone, showAll = false }: {
  showAll?: boolean
  targets: ChatItem[]
  name: (chat: ChatItem) => string
  line: string
  detail: string
  onBack: () => void
  onSend: (note: ForwardNote) => Promise<void>
  onDone: () => void
}) {
  const { t } = useTranslation('messaging')
  const mobile = useMobileShell()
  const { identitiesById } = useChatStore('identitiesById')
  const [note, setNote] = useState<ForwardNote>({ text: '', toUserIds: [] })
  const [open, setOpen] = useState(showAll)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const send = async () => {
    setSending(true)
    setError(null)
    try {
      await onSend(note)
      onDone()
    } catch (e) {
      setError(messageForUser(e, { fallback: t('forward.failed'), scope: 'chat/forward' }))
    } finally {
      setSending(false)
    }
  }
  const only = targets.length === 1 ? targets.at(0) : undefined
  const face = (chat: ChatItem) => {
    if (!mobile && chat.kind === 'topic') return <TopicMark sourceId={chat.source_chat_id} size="md" />
    const avatar = chatAvatar(chat, name(chat), identitiesById)
    return avatar ? <Avatar {...avatar} size={mobile ? 32 : 'md'} /> : <MessageSquare size={20} className="shrink-0" style={{ color: 'var(--faint-fg)' }} />
  }
  return (
    <Sheet onClose={onBack} focusFrame={mobile} desktopWidth="min(420px, 100%)" mobileFitContent testId="forward-confirm" ariaLabel={t('forward.title')}>
      {mobile && <PhoneBottomSheetHeader title={t('forward.title')} closeLabel={t('common.close')} onClose={onBack} />}
      <div className={cn('flex flex-col gap-3', mobile ? '!p-4' : '!p-5')}>
        <div className="text-[length:var(--font-body)] text-[var(--muted-fg)]">{t('forward.sendTo')}</div>
        {only ? (
          <div className="flex min-w-0 items-center gap-3" data-forward-to={only.id}>
            {face(only)}
            <span className={cn('min-w-0 text-[length:var(--font-body)] font-medium text-[var(--fg)]', mobile ? '[overflow-wrap:anywhere]' : 'truncate')}>{name(only)}</span>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {targets.map((chat) => (
              <div key={chat.id} data-forward-to={chat.id} className={cn('flex flex-col items-center gap-1', mobile ? 'min-w-0 max-w-20' : 'w-14')} title={name(chat)}>
                {face(chat)}
                <span className={cn('w-full truncate text-center', mobile ? 'text-xs font-medium' : 'text-[length:var(--font-caption)] text-[var(--muted-fg)]')}>{name(chat)}</span>
              </div>
            ))}
          </div>
        )}
        <div className="rounded-[var(--radius-control)] bg-[var(--bg-secondary)] px-3 py-2 text-[length:var(--font-body)] text-[var(--text-secondary)]" data-testid="forward-preview">
          {open
            ? <div className="max-h-[40dvh] overflow-y-auto whitespace-pre-wrap">{detail}</div>
            : <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate">{line}</span>
                <Button variant="ghost" size="sm" className="shrink-0 !min-h-0 !px-1 !text-[var(--primary)]" data-testid="forward-detail" onClick={() => setOpen(true)}>{t('forward.detail')}</Button>
              </div>}
        </div>
        <ForwardNoteEditor chat={only ?? null} onChange={setNote} />
        {error ? <p role="alert" className="!m-0 text-[length:var(--font-caption)] text-[var(--danger-fg)]">{error}</p> : null}
        <div className={cn('flex justify-end gap-3', mobile && '[&>button]:min-h-11 [&>button]:rounded-2xl [&>button]:text-xs')}>
          <Button variant="secondary" onClick={onBack} data-testid="forward-cancel">{t('common.cancel')}</Button>
          <Button variant="primary" onClick={() => void send()} disabled={sending} data-testid="forward-send">
            {sending ? t('forward.forwarding') : t('forward.send')}
          </Button>
        </div>
      </div>
    </Sheet>
  )
}

/** The dialog with the live list: subscribes only while it is open. */
export function LiveForwardMessageDialog(props: Omit<ComponentProps<typeof ForwardMessageDialog>, 'chats' | 'contacts' | 'contactsStatus' | 'ownerId'>) {
  const { chats } = useChatStore('chats')
  const { user } = useAuth()
  useReadContacts()
  const { contacts, contactsStatus } = useContactsStore()
  // An own agent's conversation is placed by its task's latest turn, as the chat list places it.
  const placed = useNativeAgentChats(chats)
  // Mounted when a forward is asked: the page opens in the window it was asked from.
  return <InRequestWindow><ForwardMessageDialog {...props} chats={placed} contacts={contacts} contactsStatus={contactsStatus} ownerId={user?.id} /></InRequestWindow>
}
