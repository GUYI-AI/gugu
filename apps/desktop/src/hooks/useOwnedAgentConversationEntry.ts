import { hostOwnedAgentResources, resumeOwnedAgentResources, suspendOwnedAgentResources } from '@/lib/ownedAgentResources'
import { useRetiredAssistant } from '@/lib/retiredAssistant'
import type { NativeComposerDraft } from '@/lib/nativeComposerHandoff'
import { appendToDraft, useChatStoreReader } from '@/store/chatContext'
import { composeSessionDraft } from '@/lib/composeDraft'
import { useCallback, useEffect, useRef } from 'react'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { directoryDevices, directoryRows, liveDeviceSessions } from '@/session/shared/remote-sessions/session-directory'
import { APP_SHOW_SESSION_EVENT } from '@/session/shared/extensions/app-runtime-protocol'
import { desktopIpc } from '@/platform/desktopIpc'
import { installOwnedAgentEntry, isOwnedAgent, ownedAgentConversation, type OwnedAgentOpenReceipt, type OwnedAgentPlace } from '@/lib/ownedAgentConversation'
import { parseSessionpageAgentContext } from '@/lib/sessionpageAgentProjection'
import { openTarget, type SenderFile } from '@/lib/guguLinks'
import { notify } from '@/lib/notices'
import { messageForUser } from '@/lib/userFacingError'
import { readSessionpageViewRequestBridge } from '@/lib/sessionpageViewRequestBridge'
import { requestComposerEntryFocus } from '@/lib/composerEntryFocus'
import type { GroupParticipantRequest } from '@/session/renderer/features/chats/group-participant-requests'

/**
 * The task is up: the file beside its conversation, as a link in that conversation opens. Beside a group the task has half
 * the window: the file in front of its conversation, so what was asked for has the room.
 */
async function openFileInSession(target: Awaited<ReturnType<typeof ownedAgentConversation>>, file: SenderFile, besideGroup: boolean): Promise<void> {
  const [{ machineCodec }, { prepareSessionPane }, { makeFileLinkHandlers }] = await Promise.all([
    import('@renderer/lib/machine-routing'), import('@renderer/features/sessions/session-pane-ready'), import('@renderer/features/sessions/stores/open-file-in-file-editor'),
  ])
  const projectId = target.kind === 'local' ? target.projectId : machineCodec(target.deviceId).inbound(target.session.projectId)
  const sessionId = target.kind === 'local' ? target.sessionId : target.session.conversationId
  await prepareSessionPane(projectId, sessionId)
  await makeFileLinkHandlers(projectId, sessionId, besideGroup ? { from: null } : { beside: true }).onOpenFile(file.path, file.at)
}

type OwnedAgentEntryInput = Parameters<typeof useOwnedAgentConversationEntry>[0]
type ReadChats = ReturnType<typeof useChatStoreReader>
type SessionTarget = Awaited<ReturnType<typeof ownedAgentConversation>>

function stageDraft(
  store: ReturnType<ReadChats>, chatId: string | undefined, draft: string | NativeComposerDraft | undefined,
) {
  const incoming: NativeComposerDraft | undefined = typeof draft === 'string' ? { text: draft } : draft
  const text = incoming
    ? incoming.append
      ? appendToDraft(chatId ? store.drafts?.[chatId] ?? '' : '', incoming.text)
      : incoming.text
    : chatId ? store.drafts?.[chatId] ?? '' : ''
  const carried = [
    ...(chatId ? store.draftAttachments?.[chatId] ?? [] : []),
    ...(incoming?.files ?? []).map(file => ({
      id: crypto.randomUUID(),
      file,
      kind: file.type.startsWith('image/') ? 'image' as const : 'file' as const,
    })),
  ]
  if (incoming && chatId) {
    store.writeDraft(chatId, text)
    store.setDraftAttachments(chatId, carried)
  }
  return { text, carried }
}

type OpenAttempt = {
  state: OwnedAgentEntryInput
  store: ReturnType<ReadChats>
  chatId: string | undefined
  sourceChatId: string | undefined
  purpose: 'resource' | undefined
  receipt: OwnedAgentOpenReceipt | undefined
  file: SenderFile | undefined
  place: OwnedAgentPlace | undefined
  staged: ReturnType<typeof stageDraft>
  cancelGroupRequest: { current: GroupParticipantRequest | undefined }
  readLatestChats: ReadChats
  isLatest: () => boolean
  isCurrent: () => boolean
}

function showChatBehindSession({ state, sourceChatId, chatId, place, store }: OpenAttempt): void {
  // The phone task is a pushed layer. Keep its IM opener selected underneath
  // so Back returns there instead of exposing an empty agent DM.
  if (sourceChatId || state.mobile) return
  if (chatId && !place) store.setActiveChatId(chatId)
  if (place !== 'window') state.onOpen()
}

function groupSessionTarget(target: SessionTarget) {
  return target.kind === 'local' ? target : { projectId: target.session.projectId, sessionId: target.session.conversationId }
}

function prepareGroupArgs({ sourceChatId, state, cancelGroupRequest }: OpenAttempt, target: SessionTarget): [] | [string] {
  if (!sourceChatId || state.mobile) return []
  const bridge = readSessionpageViewRequestBridge()
  if (!bridge?.prepareGroupSession) throw new Error('The session page is not ready to open a group participant')
  cancelGroupRequest.current = bridge.prepareGroupSession(sourceChatId, groupSessionTarget(target))
  const requestId = cancelGroupRequest.current.requestId
  return requestId ? [requestId] : []
}

function clearSentDraft({ chatId, staged: { text, carried }, isCurrent, readLatestChats }: OpenAttempt): void {
  if (!chatId || !isCurrent()) return
  const latest = readLatestChats()
  if (latest.drafts?.[chatId] === text) latest.writeDraft(chatId, '')
  const ids = new Set(carried.map(one => one.id))
  latest.setDraftAttachments(chatId, (latest.draftAttachments?.[chatId] ?? []).filter(one => !ids.has(one.id)))
}

function settleOpenAttempt({ state, chatId, purpose, receipt, isCurrent }: OpenAttempt, target: SessionTarget): void {
  if (!state.mobile && isCurrent()) {
    requestComposerEntryFocus(purpose ? null : 'session:' + (target.kind === 'local' ? target.sessionId : target.session.conversationId))
  }
  if (purpose && chatId && isCurrent()) {
    hostOwnedAgentResources(state.ownerId, chatId, groupSessionTarget(target))
  }
  if (!isCurrent()) receipt?.reject(new Error('The conversation opening was superseded'))
  else receipt?.resolve()
}

async function finishOpenAttempt(attempt: OpenAttempt, target: SessionTarget): Promise<void> {
  const { state, sourceChatId, receipt, file, place, staged: { text, carried } } = attempt
  if (!attempt.isCurrent()) {
    receipt?.reject(new Error('The conversation opening was superseded'))
    return
  }
  showChatBehindSession(attempt)
  const requestArgs = prepareGroupArgs(attempt, target)
  if (place === 'window') {
    const [{ machineCodec }, { openInWindow }] = await Promise.all([import('@renderer/lib/machine-routing'), import('@renderer/app/screen-layout-actions')])
    openInWindow(target.kind === 'local'
      ? { kind: 'session', projectId: target.projectId, sessionId: target.sessionId }
      : { kind: 'session', projectId: machineCodec(target.deviceId).inbound(target.session.projectId), sessionId: target.session.conversationId })
  } else if (text || carried.length) {
    const row = target.kind === 'remote' ? target : {
      session: { conversationId: target.sessionId, projectId: target.projectId } as SessionpageSessionSummary,
    }
    await composeSessionDraft(row, text, state.mobile, carried.map(one => one.file), ...requestArgs)
    clearSentDraft(attempt)
  } else if (state.mobile && target.kind === 'remote') {
    window.dispatchEvent(new CustomEvent(APP_SHOW_SESSION_EVENT, { detail: { deviceId: target.deviceId, session: target.session } }))
  } else {
    await openTarget({ ...(target.kind === 'local'
      ? { kind: 'session', sessionId: target.sessionId, projectId: target.projectId }
      : { kind: 'session', sessionId: target.session.conversationId, projectId: target.session.projectId, deviceId: target.deviceId }), ...(place === 'beside' ? { beside: true } : {}) }, ...requestArgs)
    if (file) await openFileInSession(target, file, !!sourceChatId)
  }
  settleOpenAttempt(attempt, target)
}

function failOpenAttempt({ state, chatId, purpose, receipt, cancelGroupRequest, isLatest, isCurrent }: OpenAttempt, error: unknown): void {
  if (isLatest()) cancelGroupRequest.current?.()
  if (purpose && chatId && isLatest()) resumeOwnedAgentResources(state.ownerId, chatId)
  if (receipt) receipt.reject(error)
  else if (isCurrent()) notify({ tier: 'error', title: messageForUser(error) })
}

/** Ownership is checked before looking up a private timeline. An async open cannot cross an account switch. */
export function useOwnedAgentConversationEntry(input: {
  ownerId: string; chats: () => readonly ChatItem[]; contacts: () => readonly ContactUser[]; mobile: boolean; onOpen: () => void
}): (chatId: string | undefined, peerId?: string, draft?: string | NativeComposerDraft, sourceChatId?: string, purpose?: 'resource', receipt?: OwnedAgentOpenReceipt, file?: SenderFile, place?: OwnedAgentPlace) => boolean {
  // Read at open time: subscribing here re-rendered the whole shell on every draft write and identity update.
  const readChats = useChatStoreReader()
  // The account IM repository already retains canonical ownership. Cold offline
  // entry must not depend on the network-only contact relationship refresh.
  const mine = useRetiredAssistant()
  const assistantId = mine.state === 'value' ? mine.value.agentId : null
  const current = useRef({ ...input, readChats, assistantId })
  current.current = { ...input, readChats, assistantId }
  const generation = useRef(0)
  const cancelGroupRequest = useRef<GroupParticipantRequest | undefined>(undefined)
  useEffect(() => () => { ++generation.current; cancelGroupRequest.current?.() }, [input.ownerId])
  // `place`: a Ctrl/Cmd-click opens the agent's task beside what the screen view shows (the session's beside path); a
  // double-click on its row opens it in a window of its own (the session row's 在新窗口打开, openInWindow).
  const open = useCallback((chatId: string | undefined, peerId?: string, draft?: string | NativeComposerDraft, sourceChatId?: string, purpose?: 'resource', receipt?: OwnedAgentOpenReceipt, file?: SenderFile, place?: OwnedAgentPlace) => {
    const state = current.current
    const asked = ++generation.current
    cancelGroupRequest.current?.()
    const store = state.readChats()
    const peer = state.chats().find(chat => chat.id === chatId && chat.kind === 'dm')?.peer_user_id ?? peerId
    const contact = state.contacts().find(one => one.id === peer) ?? (peer ? store.identitiesById[peer] : undefined)
    // A retired assistant's DM is an archive read as a chat (its conversation and files stay), not a 1:1 with an agent.
    if (!contact || !isOwnedAgent(contact, state.ownerId) || contact.id === state.assistantId) return false
    if (purpose && chatId) suspendOwnedAgentResources(state.ownerId, chatId)
    const staged = stageDraft(store, chatId, draft)
    const api = desktopIpc()
    const attempt: OpenAttempt = {
      state, store, chatId, sourceChatId, purpose, receipt, file, place, staged, cancelGroupRequest,
      readLatestChats: () => current.current.readChats(),
      isLatest: () => asked === generation.current,
      isCurrent: () => asked === generation.current && current.current.ownerId === state.ownerId,
    }
    void ownedAgentConversation(contact.id, {
      // Read when opening, not subscribed: the shell that calls this re-rendered on every device heartbeat. Same list the
      // devices store publishes (computers, then phones).
      rows: directoryRows(directoryDevices(), liveDeviceSessions()),
      localContext: async () => api ? parseSessionpageAgentContext(await api.invoke('sessionpage:agent-context', contact.id)) : null,
    }).then(target => finishOpenAttempt(attempt, target)).catch(error => failOpenAttempt(attempt, error))
    return true
  }, [])
  useEffect(() => installOwnedAgentEntry({ open, owns: id => id !== current.current.assistantId && isOwnedAgent(current.current.contacts().find(contact => contact.id === id) ?? current.current.readChats().identitiesById[id], current.current.ownerId) }), [open, input.ownerId])
  return open
}
