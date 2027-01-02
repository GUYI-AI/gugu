/**
 * @@@account-list - one signed-in account's synced state, put together: the cell table, what reads it (my list, the
 * rosters, the account log) and what is drawn from it. Everything the list shows is written into the table and nowhere
 * else; the React provider (store/chat.tsx) only holds what is published here.
 */
import type { PostgrestSingleResponse } from '@supabase/supabase-js'
import type { ChatItem, MessageItem } from '@gugu/core/shared/types/chat'
import { isRoomChat } from '@gugu/core/shared/ui/chatModels'
import type { MessageArrival } from '@gugu/core/shared/ui/notificationModels'
import { desktopIpc } from '../../platform/desktopIpc'
import { nativePersonalPublicationChannel } from '../../session/shared/core/sessions/sessionEvents'
import { headOf, PAGE, readIdentityRemoval, type AccountRevisionOperation } from '@gugu/core/shared/accountLog'
import { readAliasChange, readRevisionResourceKey } from '../account/accountEvents'
import { followAccountEvents } from '../account/followAccountEvents'
import { createAccountLog, type AccountListeners } from '../account/accountLog'
import { askPeople, type Identity, type PeopleAsk } from '../account/displayIdentity'
import { isBeingRead, readPeopleInto } from '../account/readPeopleInto'
import { noteAttachmentChanged, noteAttachmentChangesSkipped } from '../attachmentChanges'
import { ownedAgents, placeOwnedAgents } from '../ownedAgents'
import { clearChatRemovalFacts, publishChatRemovalFacts } from '../chatRemovalBridge'
import { shownAs } from '../contactDisplayName'
import { readMyAliases } from '../messages/chatNotificationFaces'
import * as channels from '../connection'
import { requests } from '../connection/clock'
import { link } from '../connection/link'
import { attachMyCopies, conversationBehind, isConversationCurrent } from '../conversationChannel'
import { imSelectors, storeConversations, storeRosters, type AccountImRepository } from '../imRepository'
import { IdentityWriteError } from '../localSyncDb'
import { rendererLogger } from '../log'
import { announceMessageArrivals } from '../messageArrivals'
import { announceMessageGone } from '../messageGone'
import { announceLiveCalls, whisperCallsOf } from '../messages/liveCalls'
import { ingestMessages, prefetchMessages } from '../messageIngest'
import { messagePreviewLines } from '../messagePreviews'
import { isAppActive, isChatOnScreen } from '../onScreenChat'
import { isSessionOnScreen } from '../nativeConversationVisibility'
import { isConversationOf } from '../ownedAgentConversation'
import { ownerNoticeArrival, watchOwnerNotices } from './ownerNotices'
import { cloudReadTarget, writeRead } from '../readWriter'
import { hasLine, subscribeRoomChanges } from '../roomChanges'
import { announceRosterCells, announceRosterChanges, bindRosters } from '../rosterChanges'
import { commitSeatSettings } from '../seatSettings'
import { chatDb, dataClient } from '../supabase'
import { announceTopicLineChange } from '../topicLineChanges'
import { topicService } from '../topics'
import { arrivalOf, arrivalOfPreview, createAlertClaims, createCardListing, createCardReads, createMissedCalls, drawsMessageCard, notify, type AlertSettings, type CardNames } from './alerts'
import { createCellTable } from './cells'
import { isListed, lineOf, type Conversation, type ListRow, type Preview, type Setting } from '@gugu/core/shared/chat-list/conversation'
import { createInView } from './inView'
import { forgetArchivedGroups, noteGroupArchived } from '../groups/archivedGroupsRead'
import { aliasKey } from './listAnswers'
import { rosterKey } from './listEvents'
import { createListRead, type Announced, type ListNotice } from './listRead'
import { createListView } from './listView'
import { createLocalWrites } from './localWrites'
import { createRosters, restoredRoster } from './rosters'
import { optionalText, text } from '@gugu/core/shared/chat-list/wire'

const log = rendererLogger('sync/account')
const PEOPLE = 'people'

async function ask<T>(call: PromiseLike<PostgrestSingleResponse<T>>): Promise<T> {
  const { data, error } = await call
  if (error) throw Object.assign(new Error(error.message), { code: error.code })
  return data
}

/** One I just made, joined or opened, before the server's row of it comes: by its id, its name and its other side. */
const firstRow = (chat: Pick<ChatItem, 'id' | 'kind' | 'name' | 'peer_user_id' | 'created_at'>): ListRow => ({
  id: chat.id, list_v: '0', head_seq: chat.kind === 'dm' ? null : 0, latest_seq: 0, settings_v: null, peer_user_id: chat.peer_user_id ?? null,
  chat: { kind: chat.kind, status: 'active', public_id: null, name: chat.name || null, avatar_url: null, created_at: chat.created_at, source_chat_id: null, pinned_message_id: null },
  seat: { role: null, is_pinned: false, notification_level: 'all', settings_version: 0, read: { seq: 0, version: 0 }, activity: { at: null, revision: '0' } },
  preview: null, first_unread: null, calls: 0, first_call: null, latest_call: null,
})

/** My message as the list draws it, in the server's own preview shape (chat_private.list_message_preview). */
function sentPreview(message: MessageItem): Preview {
  const words = message.content ?? ''
  const refers = message.content_type === 'text' && /gugu-(?:chat|widget):\/\//i.test(words)
  return {
    id: message.id, seq: message.seq, created_at: message.created_at, sender_user_id: message.sender_user_id, content_type: message.content_type,
    preview: words.slice(0, 100), ...(message.send_group_size ? { send_group_size: message.send_group_size } : {}),
    ...(message.is_sticker === true && message.content_type === 'attachment' ? { is_sticker: true } : {}),
    ...(refers ? { preview_source: words.slice(0, 1024), ...(words.length > 1024 ? { preview_source_truncated: true } : {}) } : {}),
  }
}

/** The list as a whole: not asked yet, being read for the first time, here (from the disk or the server), or not to be had. */
export type ListLoad = { read: boolean; state: 'idle' | 'loading' | 'failed' }

export type Named = { chatId: string; personId?: undefined } | { personId: string; chatId?: undefined }
export type AccountList = ReturnType<typeof createAccountList>

export function createAccountList(at: {
  repository: AccountImRepository
  listeners: AccountListeners
  publish: (rows: ChatItem[]) => void
  load: (load: ListLoad) => void
  /** It left my list for good (left, removed, dissolved): whatever is kept for it here goes. */
  removed: (chatId: string) => void
  /** I may not read it any more: its messages go. */
  unreadable: (chatId: string) => void
  alerts: () => AlertSettings
  /** Its window follows its newest message, with no jump to an unread one under way. */
  atEnd: (chatId: string) => boolean
  /** The newest message its window holds, 0 for none. */
  newest: (chatId: string) => number
}) {
  const { repository } = at
  const viewerId = repository.accountId
  let stopped = false
  const claim = createAlertClaims()
  const missed = createMissedCalls()
  // @@@cold-start-card: my list as the last run stored it, read before this run stores anything over it.
  const lastRun = repository.snapshot().chat
  // An agent's unread notices to me count as its conversation's unread ones on the card (@@@owner-notices).
  const cardReads = createCardReads(viewerId, lastRun.map(({ id }) => id),
    row => row.kind === 'dm' && !!row.peer_user_id && notices.unread(row.peer_user_id))
  const cardListing = createCardListing(viewerId, lastRun.length ? new Map(lastRun.map(({ id, value }) => [id, lineOf(value).latest_seq])) : null)
  const failed = (what: string) => (error: unknown): void => { if (!stopped) log.error({ error: String(error) }, what) }
  // @@@owned-agents-changed — the main process keeps its own copy of my agents' names (the tasks' names) and naming
  // facts, and listens to no channel of its own: one word tells it to read them again. Said once for a batch that names an
  // agent I hold as mine, once more when the read of ones it named that I did not hold says one is mine (a batch with both
  // says it twice; the main process reads one at a time, and words said during a read fold into one more read after
  // it), and once whenever my whole list was read (a start, a return, too far behind): what the log said meanwhile is
  // told to nobody.
  const ownedAgentsChanged = (removed = false): void => {
    // A removal makes the host's presence check due. Only the host's own cloud read can retire a task.
    void desktopIpc()?.invoke('sessionpage:owned-agents-changed', ...(removed ? ['removed'] : [])).catch(failed('my agents\' change could not reach this computer\'s tasks'))
  }

  const table = createCellTable(viewerId, group => behind(group))
  const people = (rows: Identity[], sent?: PeopleAsk): Promise<void> => repository.putIdentities(rows, sent)

  // ── Who is read by id ────────────────────────────────────────────────────

  /** People I hold whose own row changed, and those an answer named without them. */
  const owed = new Set<string>()
  /** Of those, the ones an agent_changed named that I did not hold: mine or not is known when their row is read. */
  const maybeMine = new Set<string>()
  let readingOwed = false
  function readOwed(): void {
    if (stopped || readingOwed || !owed.size || requests.waiting(PEOPLE)) return
    const ids = [...owed]
    owed.clear()
    readingOwed = true
    readPeopleInto(repository, ids).then((rows) => {
      placeOwnedAgents(viewerId, ids, rows)
      // An agent_changed named one I did not hold: told only now that its row says it is mine (@@@owned-agents-changed).
      if (rows.some(row => maybeMine.has(row.id) && row.type === 'agent' && row.owner_user_id === viewerId)) ownedAgentsChanged()
      for (const id of ids) maybeMine.delete(id)
      if (rows.length < ids.length) log.error({ asked: ids.length, answered: rows.length }, 'people the list names have no row')
      requests.done(PEOPLE)
    }, (error: unknown) => {
      if (stopped) return
      log.error({ error: String(error), people: ids.length }, 'people could not be read')
      for (const id of ids) owed.add(id)
      requests.failed(PEOPLE, readOwed)
    }).finally(() => { readingOwed = false; readOwed() })
  }
  function unnamed(ids: readonly string[]): void {
    if (!ids.length) return
    const held = imSelectors.identitiesById(repository.snapshot())
    for (const id of ids) if (!held[id]) owed.add(id)
    readOwed()
  }
  /** People an event carries (a roster seat, a row of my list): stored, as of now, when I do not hold them and no read of them
   * is under way; one I hold who looks other there, or one a read is under way for, is read by id after it. */
  const heard = (rows: readonly Identity[]): Promise<void> => {
    const held = imSelectors.identitiesById(repository.snapshot())
    for (const row of rows) { const was = held[row.id]; if (was ? was.display_name !== row.display_name || was.avatar !== row.avatar : isBeingRead(row.id)) owed.add(row.id) }
    readOwed()
    const fresh = rows.filter(row => !held[row.id] && !isBeingRead(row.id))
    return fresh.length ? people(fresh, askPeople()) : Promise.resolve()
  }

  // ── What I read ──────────────────────────────────────────────────────────

  const writes = createLocalWrites({ table, commit: (id, set) => commitSeatSettings(id, viewerId, set), sendRead: (id, seq, answered, queued) => writeRead(cloudReadTarget(id, seq), { answered, queued }) })
  const inView = createInView({ onScreen: isChatOnScreen, atEnd: id => writes.readsWhole(id) || at.atEnd(id), isCurrent: id => isConversationCurrent(viewerId, id), newest: at.newest, saw: writes.saw })

  // ── What is drawn and stored ─────────────────────────────────────────────

  /** The server answered my whole list in this run. */
  let answered = false
  /** The list as last published. */
  let shown: readonly ChatItem[] = []
  const load = { read: false, state: 'idle' as ListLoad['state'] }
  const say = (next: Partial<ListLoad>): void => { Object.assign(load, next); at.load({ ...load }) }

  const notices = watchOwnerNotices({
    tell: (notice) => {
      const chat = view.rows().find(row => isConversationOf(row.kind, row.peer_user_id, notice.agentUserId))
      if (!chat) return false
      // Looking at that session is looking at the conversation; the conversation itself is `notify`'s to judge.
      if (!(isAppActive() && isSessionOnScreen(notice.sessionId))) ring(ownerNoticeArrival(notice, chat), chat, chat.id)
      return true
    },
    unreadChanged: replaced => { if (answered) cardReads(shown, replaced) },
  })

  const view = createListView({
    table,
    quote: previews => messagePreviewLines(previews.map(preview => ({ preview: optionalText(preview, 'preview'), source: optionalText(preview, 'preview_source'), truncated: preview.preview_source_truncated === true }))),
    publish: (rows) => {
      if (stopped) return
      shown = rows
      at.publish(rows)
      if (answered) cardReads(rows)
      notices.retry()
    },
    store: cells => void storeConversations(repository, cells).catch(failed('my list could not be stored')),
    keeps: id => list.isUndecided(id),
  })

  // ── What left ────────────────────────────────────────────────────────────

  /** Out of my list for good, or of a saved screen and not to be opened any more. */
  const gone = new Set<string>()
  /** On a saved screen and not in my list: whether it can still be opened, once asked. */
  const restored = new Map<string, Promise<void>>()
  const leftForGood = (c: Conversation): boolean => !!c.listed && (c.listed.out === 'left' || c.listed.out === 'removed' || c.listed.out === 'archived')
  const sayRemoved = (): void => publishChatRemovalFacts(viewerId, id => !stopped && gone.has(id), readRestored)

  function noteGone(ids: readonly string[]): void {
    const fresh = ids.filter(id => !gone.has(id))
    if (!fresh.length) return
    for (const id of fresh) { gone.add(id); at.removed(id) }
    sayRemoved()
  }

  /** A saved screen names conversations my list does not hold: an archived or unreadable one goes from the screen. */
  async function readRestored(ids: readonly string[]): Promise<void> {
    if (!answered) return
    const unknown = ids.filter(id => !table.get(id)?.listed && !restored.has(id))
    if (unknown.length) {
      const run = ask(chatDb.from('chats').select('id').eq('status', 'active').in('id', unknown)).then((rows: Array<{ id: string }>) => {
        const open = new Set(rows.map(row => row.id))
        if (!stopped) noteGone(unknown.filter(id => !open.has(id) && !isListed(table.get(id))))
      })
      for (const id of unknown) restored.set(id, run)
      run.catch(() => { for (const id of unknown) restored.delete(id) })
    }
    await Promise.all(ids.map(id => restored.get(id)))
  }

  function leaving(keys: ReadonlySet<string>): void {
    const left: string[] = []
    for (const id of keys) {
      const c = table.get(id)
      if (!c) continue
      // #2548 A group the server said is archived (dissolved, here or elsewhere) is told before it leaves; listed again,
      // it is not. Nothing else says so: leaving, being removed, a topic or a list that lacks it are no dissolution.
      if (c.chat?.value.kind === 'group' && (isListed(c) || c.listed?.out === 'archived')) noteGroupArchived(id, !isListed(c))
      if (isListed(c)) gone.delete(id)
      else if (leftForGood(c)) left.push(id)
    }
    noteGone(left)
  }

  // ── What the channels say besides my rows ────────────────────────────────

  const behind = (group: string): void => announceTopicLineChange(viewerId, group, { kind: 'all' })

  function told({ group, event, payload }: ListNotice): void {
    const raw = payload as Record<string, unknown>
    const topicId = optionalText(raw, 'topic_id')
    if (group && topicId && event === 'head') {
      announceTopicLineChange(viewerId, group, { kind: 'message', topicId, messageId: raw.message_id as string, createdAt: (raw.preview as Preview).created_at })
    }
    if (event !== 'row') return
    if (group && topicId) announceTopicLineChange(viewerId, group, { kind: 'row', topicId })
    // Without a line: a message was deleted or recalled. Mine without a seq: deleted for me only, and not which.
    if (raw.line === undefined) announceMessageGone(topicId ?? raw.chat_id as string, typeof raw.seq === 'number' ? raw.seq : undefined)
  }

  function announce(messages: readonly Announced[]): void {
    if (!messages.length) return
    view.flush()
    // An App package is read once per message; a banner's claim is the alerts' (a message said again may now be due).
    announceMessageArrivals(viewerId, messages.filter(({ first }) => first).flatMap(arrivalOf))
    announceLiveCalls(whisperCallsOf(messages))
    const rows = new Map(view.rows().map(row => [row.id, row]))
    for (const message of messages.flatMap(arrivalOf)) {
      if (message.calls) missed.heard(message.chat_id, message.seq)
      const chat = rows.get(message.chat_id)
      if (!chat) { log.error({ chatId: message.chat_id }, 'an announced message has no row'); continue }
      ring(message, chat)
    }
  }

  function ring(message: MessageArrival, chat: ChatItem, replaces?: string): void {
    void notify(message, chat, { accountId: viewerId, settings: at.alerts(), onScreen: isChatOnScreen, isCurrent: () => !stopped, claim, replaces,
      peerName: chat.peer_user_id ? imSelectors.identitiesById(repository.snapshot())[chat.peer_user_id]?.display_name ?? null : null,
    }).catch(failed('a message could not be notified of'))
  }

  /** What the list holds about who wrote what (@@@cold-start-card), a caller named as I call them in `aliases`. */
  function cardNames(aliases: Readonly<Record<string, string | null>>): CardNames {
    const identities = imSelectors.identitiesById(repository.snapshot())
    const name = (id: unknown): string | null => typeof id === 'string' ? identities[id]?.display_name ?? null : null
    return {
      peer: row => name(row.peer_user_id),
      // The row's latest call as the list holds it says who wrote it.
      caller: (row) => {
        const c = table.get(row.id), id = c ? lineOf(c).latest_call?.sender_user_id : null, own = name(id)
        return typeof id === 'string' && own ? shownAs(own, aliases[id]) : null
      },
      // A row without its cell is not listed: whose its newest message is cannot be told.
      newestMine: (row) => { const c = table.get(row.id); return !c || lineOf(c).preview?.sender_user_id === viewerId },
    }
  }

  /** @@@catch-up - one banner for all of it, the newest; and none for a person who is looking at the app already. */
  function catchUp(): void {
    if (stopped || !answered) return
    view.flush()
    const rows = view.rows()
    // Only which conversation rings is taken from this; the banner names people itself, so no aliases are read here.
    const newest = missed.take(rows, cardNames({})).at(-1)
    if (!newest || isAppActive()) return
    const chat = rows.find(row => row.id === newest.id), c = table.get(newest.id)
    if (!chat || !c) return
    const line = lineOf(c), message = isRoomChat(chat.kind) ? line.latest_call : line.preview
    if (!message) return
    ring(arrivalOfPreview(chat.id, message, optionalText(message, 'send_group_id'), true), chat)
  }

  // ── Reads ────────────────────────────────────────────────────────────────

  const list = createListRead({
    viewerId, table, connection: channels, link, clock: requests, people, heard, unnamed, announce, told, behind, answered: catchUp,
    server: {
      myList: ids => ask(chatDb.rpc('my_list', ids ? { p_chat_ids: [...ids] } : {})),
      isMember: async id => await ask(chatDb.rpc('is_member', { p_chat_id: id })) === true,
      topicsOf: async group => (await topicService.listTopicsOfChat(group)).map(topic => topic.chat_id),
    },
    whole: (state) => {
      rosters.review.whole(typeof state === 'string' ? state : 'answered')
      if (state === 'reading') { if (!load.read) say({ state: 'loading' }); return }
      if (state === 'failed') { say({ state: 'failed' }); return }
      view.flush()
      if (!answered) {
        cardReads(shown)
        // @@@card-caller-alias - aliases are not kept across runs, so at the first answer they are still to be read. Only a
        // host that draws the card waits for them; a failed read lists under people's own names.
        if (drawsMessageCard()) void readMyAliases().catch((error: unknown): Record<string, string | null> => {
          failed('my aliases could not be read for the message card')(error)
          return {}
        }).then((aliases) => { if (!stopped) cardListing(shown, cardNames(aliases)) })
      }
      answered = true
      say({ read: true, state: 'idle' })
      accountLog.whole(state.revision)
      sayRemoved()
    },
    decided: (id, readable) => {
      view.mark([id]) // settled: no longer kept on disk for the question's sake
      if (readable) return
      at.unreadable(id)
      noteGone([id])
      void ingestMessages(viewerId, { writes: [{ type: 'chatAccess', access: { chatId: id, unreadable: true } }] }).catch(failed('a conversation I may not read was not removed'))
    },
  })

  const rosters = createRosters({
    table, connection: channels, link, clock: requests, unnamed, heard,
    people: (rows, sent) => people(rows, sent).catch((error: unknown) => {
      if (!(error instanceof IdentityWriteError)) throw error
      repository.snapshot() // Still open: a local cache failure does not invalidate the seats.
      failed('roster identities could not be stored')(error.cause)
    }),
    lined: id => hasLine(viewerId, id),
    read: ids => ask(chatDb.rpc('list_rosters', { p_chat_ids: [...ids] })),
    changed: ids => announceRosterCells(viewerId, ids),
    moved: changes => announceRosterChanges(viewerId, changes),
    store: rooms => storeRosters(repository, rooms).catch((error: unknown) => { failed('rosters could not be stored')(error); throw error }),
  })

  const accountLog = createAccountLog({
    accountId: viewerId, listen: channels.listenAccount, onSettled: channels.onSettled, link, clock: requests, listeners: at.listeners,
    since: cursor => ask(dataClient.schema('chat').rpc('sync_since', { p_after_revision: cursor, p_limit: PAGE })),
    readWhole: list.refresh,
  })

  // ── What the account log says of people, names and files ─────────────────

  /**
   * A name of mine for somebody or for a group comes with its value; a person's own row is read if I hold one. While my
   * agents are listed, one I do not hold may be a new one of mine.
   */
  async function names(operations: readonly AccountRevisionOperation[]): Promise<void> {
    const held = imSelectors.identitiesById(repository.snapshot())
    const gonePeople: Identity[] = [], gone: string[] = []
    const listed = ownedAgents.isFetching() || ownedAgents.peekValue() !== undefined
    const changedOwned = new Set<string>()
    for (const { event, payload } of operations) {
      const raw = payload as Record<string, unknown>, alias = readAliasChange(payload)
      if (alias) {
        const key = event === 'chat_meta_changed' ? { chat_id: readRevisionResourceKey(payload, event).chatId, peer_user_id: null } : { chat_id: '', peer_user_id: text(raw, 'contact_user_id', event) }
        table.write([{ kind: 'fact', key: aliasKey(key), value: alias.alias }])
        continue
      }
      if (event !== 'agent_changed') continue
      const id = text(raw, 'agent_user_id', event), person = held[id], removed_at = readIdentityRemoval(payload)
      const known = person?.owner_user_id === viewerId || !!ownedAgents.peekValue()?.includes(id)
      if (known) changedOwned.add(id)
      if (removed_at) gone.push(id)
      if (person && removed_at) gonePeople.push({ ...person, removed_at })
      else if (!removed_at && (person || listed)) { owed.add(id); if (!person && !known) maybeMine.add(id) }
    }
    if (gone.length) placeOwnedAgents(viewerId, gone, [])
    if (changedOwned.size) ownedAgentsChanged(gone.some(id => changedOwned.has(id)))
    readOwed()
    if (gonePeople.length) await repository.putIdentities(gonePeople)
  }

  /**
   * What the log said meanwhile is not known (@@@told-again), and the rows of my agents are kept across runs: they are read
   * again, as the host reconciles its tasks. A kept "archived" would hold one restored elsewhere out of the list for good.
   */
  const agentsAgain = (): void => {
    ownedAgentsChanged()
    for (const person of Object.values(imSelectors.identitiesById(repository.snapshot()))) {
      if (person.type === 'agent' && person.owner_user_id === viewerId && !person.removed_at) owed.add(person.id)
    }
    readOwed()
  }

  const hint = (said: unknown): void => {
    const { accountId } = said as { accountId?: unknown }
    if (accountId === viewerId) accountLog.wake(headOf(said))
  }
  const onPhone = (event: Event): void => hint((event as CustomEvent<unknown>).detail)
  const onPush = (): void => accountLog.wake(null)

  const stored = repository.snapshot()
  table.restore(stored.chat.map(row => row.value), new Map<string, { value: unknown; v?: string; owed?: string }>([
    ...stored.roster.map(({ id, value }) => [rosterKey(id), restoredRoster(value)] as const),
    ...stored.chat.flatMap(({ id, value, alias }) => alias === null ? [] : [[aliasKey({ chat_id: id, peer_user_id: value.peer_user_id }), { value: alias }] as const]),
  ]))
  const stops = [
    table.subscribe((keys) => {
      leaving(keys)
      for (const key of keys) {
        const c = table.get(key)
        if (!c) continue
        inView(key)
        // An open conversation follows its own channel; a message its list heard of that it has not is asked of it (@@@behind).
        if (c.base || c.tail.length) conversationBehind(viewerId, key, lineOf(c).latest_seq)
      }
    }),
    at.listeners.subscribe(['agent_changed', 'friendship_changed', 'chat_meta_changed'], names, agentsAgain),
    at.listeners.subscribe('message_file_changed', (operations) => {
      for (const { payload } of operations) { const id = readRevisionResourceKey(payload, 'message_file_changed').entityId; if (id) noteAttachmentChanged(id, 'account') }
    }, noteAttachmentChangesSkipped),
    subscribeRoomChanges((viewer, chatId, kind, v, seats) => {
      if (viewer === viewerId && kind === 'roster' && !(seats && rosters.seated(chatId, v, seats))) table.write([{ kind: 'fact-owed', key: rosterKey(chatId), v: String(v) }])
    }),
    attachMyCopies(viewerId, channels.listen, copies => ingestMessages(viewerId, { writes: copies })),
    bindRosters(viewerId, rosters),
    followAccountEvents({ accountId: viewerId, listen: channels.listenAccount, onAnswered: channels.onAnswered, link }),
    desktopIpc()?.eventOn(nativePersonalPublicationChannel.name, hint) ?? (() => undefined),
    notices.stop,
  ]
  window.addEventListener(nativePersonalPublicationChannel.name, onPhone)
  window.addEventListener('gugu:ios-push-reconcile', onPush)
  view.mark(table.all().map(c => c.id))
  view.flush()
  // None kept here: they are waited for from now on, also while there is no connection to ask on. ❌ said only once the read
  // goes: the App's first page is drawn when the kept list was looked at (chatListRestored), and would wait for the network.
  say(view.rows().length ? { read: true } : { state: 'loading' })
  // Their newest messages kept here, into memory: what is opened paints in its first frame, with no connection too.
  void prefetchMessages(viewerId, view.rows().map(row => row.id)).catch(failed('kept messages could not be read'))
  list.start()

  return {
    /** @@@in-view: something that may make this conversation read happened. */
    inView,
    saw: writes.saw,
    markRead: writes.markRead,
    set: (id: string, set: Setting): Promise<void> => writes.set(id, set),
    /** Reads my whole list now; a failure is the caller's. */
    async refresh(): Promise<void> { await list.refresh(); view.flush() },
    /** These conversations' rows, read now if I do not list them. */
    async rows(ids: readonly string[]): Promise<ChatItem[]> {
      await list.readNow(ids.filter(id => !isListed(table.get(id))))
      view.flush()
      return view.rows().filter(row => ids.includes(row.id))
    },
    /** One I just made, joined or opened is drawn at once; the server's `joined` for it brings its row. */
    opened(chat: Parameters<typeof firstRow>[0]): void { table.write([{ kind: 'opened', row: firstRow(chat) }]); view.flush() },
    /** My own leaving or archiving, as the server answered it. */
    left(id: string, reason: 'left' | 'archived', list_v: string | null): void {
      table.write([{ kind: 'out', id, list_v, reason }])
      if (reason === 'left') announceRosterChanges(viewerId, [{ chatId: id, memberId: viewerId, left: true }])
      view.flush()
    },
    /** My name for a group or a person, as I just saved it. */
    named(of: Named, alias: string | null): void { table.write([{ kind: 'fact', key: aliasKey({ chat_id: of.chatId ?? '', peer_user_id: of.personId ?? null }), value: alias }]) },
    /** The server took my message: I have read as far, and the list shows it. */
    sent(message: MessageItem): void {
      const { id, seq, chat_id, is_whisper = false, send_group_id = null } = message
      table.write([{ kind: 'quiet', id: chat_id, message: { id, seq, head_seq: null, mine: true, call: null, whisper: !!is_whisper, send_group_id, preview: sentPreview(message) } }])
      writes.saw(chat_id, seq)
    },
    stop(): void {
      window.removeEventListener(nativePersonalPublicationChannel.name, onPhone)
      window.removeEventListener('gugu:ios-push-reconcile', onPush)
      stopped = true
      requests.done(PEOPLE)
      clearChatRemovalFacts()
      forgetArchivedGroups()
      for (const stop of [...stops, accountLog.stop, rosters.stop, list.stop, view.stop, writes.stop]) stop()
    },
  }
}
