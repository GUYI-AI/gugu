import { useContactAliases } from '../../hooks/useContactAliases'
import { shownAs } from '../../lib/contactDisplayName'
import { useRosters } from '@/lib/rosterChanges'
import { observer } from 'mobx-react-lite'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { chatDisplayName } from '@gugu/core/shared/ui/chatModels'
import { INSTALL_CONSENT_HUMAN_WINDOW_MS } from '@/session/shared/extensions/host-actions'
import type { DispatchPicked } from '@/session/shared/extensions/app-dispatch-core'
import { RESOURCE_TEMPLATES, type ResourceTemplate } from '@/session/shared/resource-actions'
import { Button } from '../ui/Button'
import { Expand, Minimize } from '@/lib/icons'
import { cn } from '@/lib/cn'
import { appendToDraft } from '@/store/chatDraftWrites'
import { useChatStore } from '../../store/chatContext'
import { rankMentionCandidates } from '@/lib/mentionRanking'
import { useAgentActivityMs } from '@/hooks/useAgentActivityMs'
import { personId } from '@/session/shared/extensions/app-runtime-protocol'
import { useOwnedAgents } from '../settings/channels/channelAgents'
import { personPickRow, sendableConversations } from './forwardMessageUtils'
import { pickSections, type PickItem, type PickSection } from '@/lib/pick/pickSections'
import { avatarFace, conversationSections } from '@/lib/pick/sources'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { useAuth } from '../../store/auth'
import type { PromptEditorRef } from '@gugu/session-ui/react/components'
import { ChatPickSheet } from './ChatPickSheet'
import { NoteEditor } from './NoteEditor'
import { useGroupMentionProvider } from './useGroupMentionProvider'
import { DispatchMachine } from './DispatchMachine'
import { useDevicesStore } from '@/store/devicesContext'
import { partitionContactsByDevice } from '../contacts/contactsByDevice'
import { pickerSourceLabel } from '../member-picker/memberPickerModel'
import { takeDispatchAsks, type DispatchAsked } from '@/lib/dispatchAsk'
import { useRetiredAssistantId } from '../../lib/retiredAssistant'

const NEW_AGENT = 'new:agent'

/**
 * The ask speaks as Apps do (`user:<uuid>`, personId); the chat's messages, members and agents, which the @ order reads,
 * go by the bare uuid. Rows are ranked and written under that one, and handed back in the App's spelling.
 */
const uuidOf = (id: string) => id.replace(/^user:/, '')

/** A computer that takes no work now; agents whose computer is not known yet are not called offline. */
const isOffline = (section: { scope: string; online: boolean }) => !section.online && (section.scope === 'device' || section.scope === 'local')

/**
 * Whom an App hands something to (`gugu.dispatch` naming no target), drawn by the shell over whatever is on screen
 * (ExtensionConsentSheet), so the view does not change for it. Above the rows: what will go — the text, which the person may
 * change (it goes as theirs), and each pill — and, for a member of a chat, whether the chat sees it. The rows are the
 * host's own: the page's chat's agents and people, the person's own agents (the page's own first; for a draft only those
 * with a session here), a new agent, chats (a draft). A pick (`ask.pick`) is the same sheet for one of the person's own agents, listed by the
 * computer each is on: `gugu.pickAgent` in the App's words (what it is about read only), `<gugu-agent-picker>` in the sheet's own;
 * `<gugu-member-picker>`'s is the same sheet for one of a chat's members.
 * Nothing goes before the press; the App hears only what was picked.
 */
export const DispatchSheet = observer(function DispatchSheet() {
  const { t } = useTranslation('messaging')
  const { t: contactsT } = useTranslation('contacts')
  const { devices } = useDevicesStore()
  const { translate } = useSessionMessages()
  const { chats, identitiesById, profilesById, activeChatId, messages } = useChatStore('chats', 'identitiesById', 'profilesById', 'activeChatId', 'messages')
  const { user } = useAuth()
  const retiredAssistantId = useRetiredAssistantId()
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [asked, setAsked] = useState<DispatchAsked | null>(null)
  // Always mounted: it reads the person's agents when an App asks.
  const owned = useOwnedAgents(asked !== null)
  const rosterIds = useRosters(asked?.chat ? [asked.chat.id] : [])
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [query, setQuery] = useState('')
  const [text, setText] = useState('')
  const [visible, setVisible] = useState(false)
  const [spawnDevice, setSpawnDevice] = useState<string | null>(null)
  // The text, opened over the rows to read or write it whole (the corner button); closed, it is a few lines under them.
  const [textOpen, setTextOpen] = useState(false)
  const open = useRef<DispatchAsked | null>(null)
  // What goes is written in the composer's own editor (NoteEditor): it starts with the App's words, theirs to change.
  // The editor comes up after the sheet does (and its handle again once TipTap is ready): it is started once per ask, when it can take the words.
  const editor = useRef<PromptEditorRef | null>(null)
  const started = useRef<DispatchAsked | null>(null)
  const start = useCallback(() => {
    const ask = open.current
    if (!ask || ask.pick || started.current === ask || !editor.current) return
    editor.current.setText(ask.text)
    if (!ask.text || !editor.current.isEmpty()) started.current = ask
  }, [])
  const editorRef = useCallback((handle: PromptEditorRef | null) => { editor.current = handle; start() }, [start])
  useEffect(start, [asked, start])
  const roster = useMemo(() => (asked?.chat?.members ?? []).map((member) => ({ id: uuidOf(member.id), name: member.name, type: member.kind })), [asked])
  const agentIds = useMemo(() => [...roster.filter((member) => member.type === 'agent').map((member) => member.id), ...owned.map((agent) => uuidOf(agent.id))], [roster, owned])
  const activityMs = useAgentActivityMs(agentIds, identitiesById)
  const aliases = useContactAliases()
  const { mentionProvider, renderMentionIcon } = useGroupMentionProvider({ chatId: asked?.chat?.id, isGroupChat: roster.length > 0, groupMembers: roster,
    currentUserId: user?.id ?? null, messages, enabled: !asked?.pick })

  // Answered once: by the person, by running out, or by the next ask taking the sheet.
  const finish = useCallback((picked: DispatchPicked) => {
    open.current?.answer(picked)
    open.current = null
    setAsked(null)
  }, [])
  useEffect(() => takeDispatchAsks((next) => {
    open.current?.answer(null)
    open.current = next
    setAsked(next)
    const held = next.pick === 'member' && next.chat?.members.some((member) => personId(member.id) === next.preselect)
    setSelected(new Set(held ? [`member:${next.preselect}`] : next.offers.includes('my-agent') && next.preselect ? [`agent:${next.preselect}`] : []))
    setQuery('')
    setText(next.text)
    setVisible(next.visible)
    setSpawnDevice(next.spawnOn ?? null)
    setTextOpen(false)
  }), [])
  // It waits on a person, as an install's consent does; main's clock (ipc-bridge) is the longer one.
  useEffect(() => {
    if (!asked) return
    const timer = setTimeout(() => finish(null), INSTALL_CONSENT_HUMAN_WINDOW_MS)
    return () => clearTimeout(timer)
  }, [asked, finish])

  if (!asked) return null
  const needle = query.trim().toLocaleLowerCase()
  const offers = new Set(asked.offers)
  // Ranked as the chat's @ is: history counts only when the sheet is over that chat (or its topic).
  const here = chats.some((chat) => chat.id === activeChatId && (chat.id === asked.chat?.id || chat.source_chat_id === asked.chat?.id))
  const rank = <T extends { id: string; name: string; type: 'human' | 'agent' }>(rows: T[]) => rankMentionCandidates(rows, query, { chatId: here ? activeChatId : asked.chat?.id, currentUserId: user?.id, messages: here ? messages : [],
    participantIds: asked.chat ? rosterIds[asked.chat.id] : undefined, activityMs, now: Date.now() })
  const memberRows = (kind: 'agent' | 'human'): PickItem[] => rank((asked.chat?.members ?? []).filter((member) => member.kind === kind).map((member) => ({ ...member, id: uuidOf(member.id), type: member.kind, alias: aliases[uuidOf(member.id)] })))
    .map((member) => ({ ...personPickRow({ id: member.id, name: shownAs(member.name, member.alias), avatar: member.avatar, isAgent: member.kind === 'agent' }, `member:${personId(member.id)}`), also: [member.name] }))
  // The person's own agents: the one preselected first; a draft only into one whose session is here (its composer).
  const local = asked.local ? new Set(asked.local) : null
  const listedAgents = !offers.has('my-agent') ? [] : owned.filter((agent) => !asked.draft || !local || local.has(personId(agent.id)))
  const agentRows = rank(listedAgents
    .map((agent) => ({ ...agent, id: uuidOf(agent.id), name: agent.display_name, type: 'agent' as const })))
    .sort((a, b) => Number(personId(b.id) === asked.preselect) - Number(personId(a.id) === asked.preselect))
    .map((agent) => ({ ...personPickRow({ id: agent.id, name: shownAs(agent.display_name, agent.alias), avatar: agent.avatar, isAgent: true }, `agent:${personId(agent.id)}`), also: [agent.display_name] }))
  const nameOf = (chat: (typeof chats)[number]) => chatDisplayName(chat, identitiesById[chat.peer_user_id ?? '']?.display_name)
  const conversations = !offers.has('chat') ? [] : sendableConversations(chats, { ownerId: user?.id, empty: needle !== '', displayName: nameOf, identitiesById, profilesById, retiredAssistantId })
    .map((item) => ({ ...item, id: `chat:${item.id}`, parentId: item.parentId && `chat:${item.parentId}` }))
  const newRows: PickItem[] = offers.has('new-agent') ? [{ id: NEW_AGENT, name: t('dispatchPick.newAgent'), face: avatarFace({ name: '+', seed: NEW_AGENT, isAgent: true }) }] : []
  // A pick is of one agent among all of the person's: by the computer each is on, as contacts lay them out, the ones
  // that take no work now last, greyed and said so.
  const computers = !asked.pick ? [] : partitionContactsByDevice(listedAgents, [], {}, devices, user?.id).sections
    .filter((section) => section.agents.length > 0)
    .sort((a, b) => Number(isOffline(a)) - Number(isOffline(b)))
  const computerSections: PickSection<PickItem>[] = computers.map((section) => {
    const here = new Set(section.agents.map((agent) => `agent:${personId(agent.id)}`))
    const name = pickerSourceLabel({ key: section.key, kind: 'device', section, entries: [] }, contactsT)
    const rows = agentRows.filter((row) => here.has(row.id))
    return { id: `computer:${section.key}`, recalled: true,
      title: isOffline(section) ? t('dispatchPick.offlineComputer', { computer: name }) : name,
      items: isOffline(section) ? rows.map((row) => ({ ...row, face: (size) => <span className="flex opacity-40">{row.face(size)}</span> })) : rows }
  })
  const sections: PickSection<PickItem>[] = [
    { id: 'chat-agents', title: t('dispatchPick.chatAgents', { chat: asked.chat?.name ?? '' }), recalled: true, items: offers.has('agent-in-chat') ? memberRows('agent') : [] },
    { id: 'chat-people', title: t('dispatchPick.chatPeople', { chat: asked.chat?.name ?? '' }), recalled: true, items: offers.has('person-in-chat') ? memberRows('human') : [] },
    ...(asked.pick ? computerSections : [{ id: 'agents', title: t('dispatchPick.myAgents'), recalled: true, items: agentRows }]),
    { id: 'new', title: t('dispatchPick.new'), items: newRows },
    ...conversationSections(conversations, null, needle !== '', translate),
  ]
  // A preselect the sheet does not list (not the person's, gone, no composer here for a draft) ticks nothing, as without
  // one — never a hidden row the action would send to.
  const preselected = asked.preselect !== null && listedAgents.some((agent) => personId(agent.id) === asked.preselect)
  const shown = preselected ? selected : new Set([...selected].filter((id) => id !== `agent:${asked.preselect}`))
  const [picked] = shown
  // Someone picked, or the text opened, the rows give it their room; typing a name brings them back.
  const listHidden = !asked.pick && !query.trim() && (!!picked || textOpen)
  // Opened is what shows. A search brings the rows back over an opened text, and hides the button: it could not hide them.
  const textShownOpen = textOpen && listHidden
  const toMember = picked?.startsWith('member:') === true
  const said = text.trim()
  const pickedTarget = (): NonNullable<DispatchPicked>['to'] | null => {
    if (!picked) return null
    if (picked === NEW_AGENT) return { new: true, ...(spawnDevice ? { device: spawnDevice } : {}) }
    const [kind, id = ''] = picked.split(/:(.*)/)
    if (kind === 'agent') return { agent: id }
    if (kind === 'member' && asked.chat) return { chat: asked.chat.id, member: id }
    return { chat: id }
  }
  // A pick: what it is about, read only, in the App's words — nothing is written to anyone. `<gugu-agent-picker>` has
  // nothing to say above the rows: its words are the sheet's own.
  const appWords = typeof asked.pick === 'object' ? asked.pick : undefined
  const ofChat = asked.pick === 'member'
  const pick = !asked.pick ? undefined : appWords ?? { title: t(ofChat ? 'dispatchPick.chooseMember' : 'dispatchPick.chooseAgent'), search: t(ofChat ? 'dispatchPick.searchMembers' : 'dispatchPick.searchAgents'), empty: t('dispatchPick.empty'), action: t('dispatchPick.choose') }
  // What will go, as it will read: the text (theirs to change) and each pill under it.
  const preview = pick ? (appWords && (
    <div className="text-[length:var(--font-body)] text-[var(--fg)]" data-testid="dispatch-pick">
      {appWords.subject}
      <p className="m-0 mt-1 text-[var(--text-secondary)]">{appWords.body}</p>
    </div>
  )) : (
    <div className={cn('flex flex-col gap-[var(--spacing-xs)] border-t border-[var(--border-subtle)] !px-5 !py-3', 'min-h-0', listHidden && 'flex-1')} data-testid="dispatch-preview">
      <div className={cn('relative flex min-h-0 flex-col', listHidden && 'flex-1')}>
        {/* Under the rows a few lines; with them hidden (someone picked, or the text opened) it takes their room. */}
        <div className={cn('min-h-[4.5rem] overflow-y-auto rounded-[var(--radius-control)] border border-[var(--border-color)] bg-[var(--bg)] py-1 pl-2 pr-9', listHidden ? 'flex-1' : 'max-h-[7.5rem]')} data-testid="dispatch-text">
          <NoteEditor editorRef={editorRef} onChange={setText} mentionProvider={mentionProvider} renderMentionIcon={renderMentionIcon}
            placeholder={t('dispatchPick.textPlaceholder')} inputTestId="dispatch-text-input" />
        </div>
        {/* Someone picked, the rows are away already; a name typed, the rows stay: no button. */}
        {!query.trim() && (!listHidden || textOpen) && <Button variant="ghost" size="icon" className="absolute top-0.5 right-0.5" aria-expanded={textShownOpen} data-testid="dispatch-text-open"
          aria-label={translate(textShownOpen ? 'composer.collapseEditor' : 'composer.expandEditor')} onClick={() => setTextOpen(!textShownOpen)}>
          {textShownOpen ? <Minimize size={16} /> : <Expand size={16} />}
        </Button>}
      </div>
      {asked.resource && <div className="flex flex-wrap gap-1" data-testid="dispatch-templates">
        {(RESOURCE_TEMPLATES[asked.resource.kind] as readonly ResourceTemplate[]).filter(template => template.requires?.every(fact => asked.resource?.facts?.includes(fact)) ?? true).map(template => (
          <Button key={template.id} size="sm" variant="ghost" onClick={() => editor.current?.setText(appendToDraft(editor.current.getText(), t(template.textKey)))}>{t(template.labelKey)}</Button>
        ))}
      </div>}
      {asked.pills.map((pill, index) => (
        <span key={index} className="truncate text-[length:var(--font-caption)] text-[var(--text-secondary)]" data-testid="dispatch-pill">@{pill}</span>
      ))}
      {picked === NEW_AGENT && asked.spawnOn !== undefined && <DispatchMachine deviceId={spawnDevice} onPick={setSpawnDevice} />}
      {!asked.draft && toMember && (
        <label className="flex items-center gap-[var(--spacing-xs)] text-[length:var(--font-caption)] text-[var(--text-secondary)]">
          <input type="checkbox" checked={visible} onChange={(event) => setVisible(event.target.checked)} data-testid="dispatch-visible" />
          {t('dispatchPick.visible')}
        </label>
      )}
    </div>
  )
  return (
    <ChatPickSheet
      title={pick ? pick.title : asked.draft ? t('composePick.title') : t('dispatchPick.title')}
      onClose={() => finish(null)}
      testId="dispatch-sheet"
      // Mounted by the consent host, outside the page that asked: an App's own page is a page modal (--z-settings), and on
      // the default --z-modal the sheet opened under it — the click looked dead. Same layer as the consent sheet (#3857).
      zIndex="var(--z-settings-modal)"
      sections={pickSections(sections, query, expanded)}
      above={pick ? preview : undefined}
      // Hand to: whom it goes to on top, what goes below in the composer's editor; once picked, the rows give it their room.
      below={pick ? undefined : preview}
      listHidden={listHidden}
      selected={shown}
      // One at a time: another row replaces the pick, the picked row (or its chip's ×) takes it back.
      onToggle={(id) => setSelected((current) => (current.has(id) ? new Set() : new Set([id])))}
      query={query}
      onQuery={setQuery}
      onMore={(id) => setExpanded((open) => new Set([...open, id]))}
      placeholder={pick ? pick.search : t('dispatchPick.search')}
      empty={pick ? pick.empty : t('dispatchPick.empty')}
      actionLabel={pick ? pick.action : asked.draft ? t('composePick.action') : t('dispatchPick.send')}
      actionDisabled={!picked || (picked === NEW_AGENT && asked.spawnOn !== undefined && !spawnDevice) || (!pick && !said && asked.pills.length === 0)}
      onAction={() => {
        const to = pickedTarget()
        if (to) finish({ to, visible: toMember && visible, text: said })
      }}
    />
  )
})
