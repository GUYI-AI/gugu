import { useLayoutEffect, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { useUiPortalContainer } from '@gugu/session-ui/react/primitives'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { useLocale } from '@/i18n'
import { useAuth } from '@/store/auth'
import { useChatStoreReader, useChatStoreSelect, type ChatContextValue } from '@/store/chatContext'
import { isArchivedOwnedAgent, isOwnedAgent } from '@/lib/agents/ownedAgentConversation'
import { retiredAssistant } from '@/lib/retiredAssistant'
import { MessageSquare, Reply, SquareArrowRight } from '@/lib/icons'
import { selectionMenu, type FileSelectionPick } from '@shared/extensions/file-selection'
import { openCommentLine } from '@renderer/features/sessions/annotations/selection-line'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { ChatPickSheet } from '../chat/ChatPickSheet'
import { chatPickRow } from '../chat/forwardMessageUtils'
import { ForwardConfirm } from '../chat/ForwardMessageDialog'
import { IconButton } from '../ui/IconButton'
import type { FileTextSelection } from './FileTextContent'
import { selectionCite } from './quote-preview-file'

type Picked = FileSelectionPick & { at: Range; text: string }
type Selected = { owner: string; words: string; query: string; target?: ChatItem }

function ownDM(chat: ChatItem, store: ChatContextValue, owner: string, retired?: string | null) {
  const peer = chat.peer_user_id && store.identitiesById[chat.peer_user_id]
  return chat.kind === 'dm' && chat.status === 'active' && peer && peer.id !== retired &&
    isOwnedAgent(peer, owner) && !isArchivedOwnedAgent(peer, owner)
}

/** The existing selection lives in the document. Store only visibility; take the final range on the press. */
export function usePhoneFileSelection(root: RefObject<HTMLElement | null>, selectable: FileTextSelection | undefined,
  read: (body: HTMLElement, text: string) => Picked | null, back: () => void) {
  const [visible, setVisible] = useState(false)
  const [selected, setSelected] = useState<Selected>()
  const { conversation, file, sends } = selectable ?? {}
  const { resolvedLocale } = useLocale()
  const { translate } = useSessionMessages()
  const { t } = useTranslation('messaging')
  const container = useUiPortalContainer()
  const owner = useAuth().user?.id
  const reading = owner && (selected || visible) ? retiredAssistant.peek() : null
  const retired = reading?.state === 'value' ? reading.value.agentId : null
  const store = useChatStoreReader()
  const active = !!(conversation && file)
  const target = file?.target
  useLayoutEffect(() => {
    const body = root.current
    if (!active || !body) return
    const doc = body.ownerDocument
    const update = () => {
      const native = doc.getSelection()
      const range = native?.rangeCount && !native.isCollapsed && native.getRangeAt(0)
      const box = range && body.contains(range.commonAncestorContainer) && range.getBoundingClientRect()
      const panel = body.getBoundingClientRect()
      setVisible(!!box && box.bottom > panel.top && box.top < panel.bottom && !!read(body, native!.toString()))
    }
    doc.addEventListener('selectionchange', update)
    body.addEventListener('scroll', update, true)
    return () => {
      doc.removeEventListener('selectionchange', update)
      body.removeEventListener('scroll', update, true)
      setSelected(undefined)
      setVisible(false)
    }
  }, [root, active, target, read, owner])

  const eligible = useChatStoreSelect(value => owner && (visible || selected) ? value.chats : null)
  const identities = useChatStoreSelect(value => eligible ? value.identitiesById : null)
  if (!conversation || !file || !selectable) return {}
  const agents = eligible?.filter(chat => ownDM(chat, store(), owner!, retired)) ?? []
  const press = async (action: string) => {
    const body = root.current
    const native = body?.ownerDocument.getSelection()
    if (!body || !native || native.isCollapsed) return
    const picked = read(body, native.toString())
    if (!picked) return
    const { at, ...pick } = picked
    if (action === 'send') openCommentLine(conversation, at, body, { kind: 'file', file, places: pick.places, text: pick.text }, container ?? null, 'bottom')
    if (action === 'agent' && owner) setSelected({ owner, words: native.toString(), query: '' })
    native.removeAllRanges()
    setVisible(false)
    if (action === 'cite') {
      await selectable.cite(selectionCite(conversation, file, pick))
      back()
    }
  }
  const label = translate('apps.manageForkAction')
  const items = selectionMenu(conversation, true, !!sends, resolvedLocale, true).filter(item => item.id !== 'copy')
  const buttons = visible && <div className="flex min-w-0 flex-1 items-center justify-center gap-3">
    {items.map(({ id, label: name }) => <IconButton key={id} size="lg" aria-label={name} data-file-selection-action={id}
      onPointerDown={event => event.preventDefault()} onClick={() => void press(id)}>{id === 'cite' ? <Reply /> : <MessageSquare />}</IconButton>)}
    {!!agents.length && <IconButton size="lg" aria-label={label} data-file-selection-action="agent" onPointerDown={event => event.preventDefault()}
      onClick={() => void press('agent')}><SquareArrowRight /></IconButton>}
  </div>
  if (!selected || !identities || selected.owner !== owner) return { buttons }
  const name = (chat: ChatItem) => identities[chat.peer_user_id!]?.display_name ?? ''
  const to = agents.find(chat => chat.id === selected.target?.id && chat.peer_user_id === selected.target.peer_user_id)
  const close = () => setSelected(undefined)
  const dialog = to ? <ForwardConfirm targets={[to]} name={name} line={selected.words} detail={selected.words} showAll
    onBack={() => setSelected({ ...selected, target: undefined })} onDone={close} onSend={async note => {
      const latest = store()
      const peer = latest.chats.find(chat => chat.id === to.id && chat.peer_user_id === to.peer_user_id)
      if (!peer || !ownDM(peer, latest, selected.owner, retired)) throw new Error(t('forward.failed'))
      await latest.sendMessageToChat(peer.id, [selected.words, note.text].filter(Boolean).join('\n'))
    }} /> : <ChatPickSheet single testId="selection-agent" title={label} onClose={close}
    rows={agents.filter(chat => name(chat).toLowerCase().includes(selected.query.toLowerCase())).map(chat => chatPickRow(chat, name(chat), identities))}
    selected={new Set()} onToggle={id => setSelected({ ...selected, target: agents.find(chat => chat.id === id) })}
    query={selected.query} onQuery={query => setSelected({ ...selected, query })} placeholder={t('forward.searchChats')}
    empty={t('forward.noResults')} actionLabel={t('forward.next')} onAction={() => {}} />
  return { buttons, dialog }
}
