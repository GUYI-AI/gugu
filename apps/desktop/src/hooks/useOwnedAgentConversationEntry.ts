import { hostOwnedAgentResources, resumeOwnedAgentResources, suspendOwnedAgentResources } from '@/lib/ownedAgentResources'
import { readIsPhoneAgent } from '@/lib/agents/readIsPhoneAgent'
import { useRetiredAssistant } from '@/lib/retiredAssistant'
import type { NativeComposerDraft } from '@/lib/nativeComposerHandoff'
import { appendToDraft, useChatStoreReader } from '@/store/chatContext'
import { composeSessionDraft } from '@/lib/composeDraft'
import { useCallback, useEffect, useRef } from 'react'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { directoryDevices, directoryRows, liveDeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory'
import { APP_SHOW_SESSION_EVENT } from '@/session/shared/extensions/app-runtime-protocol'
import { desktopIpc } from '@/platform/desktopIpc'
import { agentConversationOf, installOwnedAgentEntry, isMissingConversation, isOwnedAgent, OpeningSuperseded, ownedAgentConversation, type OwnedAgentOpenReceipt, type OwnedAgentPlace } from '@/lib/ownedAgentConversation'
import { parseSessionpageAgentContext } from '@/lib/sessionpageAgentProjection'
import { openTarget, type SenderFile } from '@/lib/guguLinks'
import { notify } from '@/lib/notices'
import { messageForUser } from '@/lib/userFacingError'
import { readSessionpageViewRequestBridge } from '@/lib/sessionpageViewRequestBridge'
import { requestComposerEntryFocus } from '@/lib/composerEntryFocus'
import type { GroupParticipantRequest } from '@/session/renderer/features/chats/group-participant-requests'
import { AGENT_CONTEXT_CHANNEL } from '@/session/shared/lib/ipc/shell-port'

/** Open a file beside its session, or over it when the session already shares the window with a group. */
async function openFileInSession(target: Awaited<ReturnType<typeof ownedAgentConversation>>, file: SenderFile, besideGroup: boolean): Promise<void> {
  const [{ machineCodec }, { prepareSessionPane }, { makeFileLinkHandlers }] = await Promise.all([
    import('@renderer/lib/machine-routing'), import('@renderer/features/sessions/session-pane-ready'), import('@renderer/features/sessions/stores/open-file-in-file-editor'),
  ])
  const projectId = target.kind === 'local' ? target.projectId : machineCodec(target.deviceId).inbound(target.session.projectId)
  const sessionId = target.kind === 'local' ? target.sessionId : target.session.conversationId
  await prepareSessionPane(projectId, sessionId)
  await makeFileLinkHandlers(projectId, sessionId, besideGroup ? { from: null } : { beside: true }).onOpenFile(file.path, file.at)
}

/** A plain sidebar open may raise a window; carrying content or opening group resources must run its normal flow. */
function isPlainSidebarOpen(mobile: boolean, place: OwnedAgentPlace | undefined, sourceChatId: string | undefined, purpose: string | undefined, file: SenderFile | undefined, text: string, attachments: number): boolean {
  return !mobile && !place && !sourceChatId && !purpose && !file && !text && attachments === 0
}

async function showBlockOf(chatId: string, place: OwnedAgentPlace | undefined, onOpen: () => void, isCurrent: () => boolean): Promise<void> {
  const [{ showBesideOnScreen, showOnScreen }, { appState }] = await Promise.all([import('@renderer/app/screen-layout-actions'), import('@renderer/lib/stores/app-state-ref')])
  if (!isCurrent()) return
  onOpen()
  appState.history.step(() => (place === 'beside' ? showBesideOnScreen : showOnScreen)({ kind: 'chat', chatId }))
}

/** 详情 goes beside the conversation that was just opened; a phone draws its own page and asks for none. */
async function openDetailsOf(target: Awaited<ReturnType<typeof ownedAgentConversation>>, purpose: string | undefined, mobile: boolean, isCurrent: () => boolean): Promise<void> {
  if (purpose !== 'details' || mobile || !isCurrent()) return
  const { machineCodec } = await import('@renderer/lib/machine-routing')
  readSessionpageViewRequestBridge()?.openDetails?.(target.kind === 'local'
    ? { projectId: target.projectId, sessionId: target.sessionId }
    : { projectId: machineCodec(target.deviceId).inbound(target.session.projectId), sessionId: target.session.conversationId })
}

/** Ownership is checked before looking up a private timeline. An async open cannot cross an account switch. */
export function useOwnedAgentConversationEntry(input: {
  ownerId: string; chats: () => readonly ChatItem[]; mobile: boolean; onOpen: () => void
}): (chatId: string | undefined, peerId?: string, draft?: string | NativeComposerDraft, sourceChatId?: string, purpose?: 'resource' | 'details', receipt?: OwnedAgentOpenReceipt, file?: SenderFile, place?: OwnedAgentPlace) => boolean {
  // Read at open time: subscribing here re-rendered the whole shell on every draft write and identity update.
  const readChats = useChatStoreReader()
  // The local IM repository retains ownership for offline entry.
  // Read canonical ownership from the account IM repository. Cold offline entry cannot depend on network-only contacts.
  const mine = useRetiredAssistant()
  const assistantId = mine.state === 'value' ? mine.value.agentId : null
  const current = useRef({ ...input, readChats, assistantId })
  current.current = { ...input, readChats, assistantId }
  const generation = useRef(0)
  const cancelGroupRequest = useRef<GroupParticipantRequest | undefined>(undefined)
  useEffect(() => () => { ++generation.current; cancelGroupRequest.current?.() }, [input.ownerId])
  // Ctrl/Cmd-click opens beside the current view. A double-click opens a new window.
  const open = useCallback((chatId: string | undefined, peerId?: string, draft?: string | NativeComposerDraft, sourceChatId?: string, purpose?: 'resource' | 'details', receipt?: OwnedAgentOpenReceipt, file?: SenderFile, place?: OwnedAgentPlace) => {
    const state = current.current
    const asked = ++generation.current
    const isLatest = () => asked === generation.current
    const isCurrent = () => isLatest() && current.current.ownerId === state.ownerId
    cancelGroupRequest.current?.()
    const store = state.readChats()
    const agentId = agentConversationOf('dm', state.chats().find(chat => chat.id === chatId && chat.kind === 'dm')?.peer_user_id ?? peerId)
    if (!agentId) return false
    if (purpose && chatId) suspendOwnedAgentResources(state.ownerId, chatId)
    const incoming: NativeComposerDraft | undefined = typeof draft === 'string' ? { text: draft } : draft
    const existing = chatId ? store.drafts?.[chatId] ?? '' : ''
    const text = incoming?.append ? appendToDraft(existing, incoming.text) : incoming?.text ?? existing
    const carried = [...(chatId ? store.draftAttachments?.[chatId] ?? [] : []), ...(incoming?.files ?? []).map(file => ({ id: crypto.randomUUID(), file, kind: file.type.startsWith('image/') ? 'image' as const : 'file' as const }))]
    if (incoming && chatId) { store.writeDraft(chatId, text); store.setDraftAttachments(chatId, carried) }
    const api = desktopIpc()
    void ownedAgentConversation(agentId, {
      // Read the directory on demand so device heartbeats do not re-render the shell.
      rows: directoryRows(directoryDevices(), liveDeviceSessions()),
      localContext: async () => api ? parseSessionpageAgentContext(await api.invoke(AGENT_CONTEXT_CHANNEL, agentId)) : null,
      onPhone: () => readIsPhoneAgent(agentId, store.getImRepository),
    }).then(async target => {
      const superseded = () => receipt?.reject?.(new OpeningSuperseded('The conversation opening was superseded'))
      if (!isCurrent()) return superseded()
      const destination = target.kind === 'local' ? target : { projectId: target.session.projectId, sessionId: target.session.conversationId }
      const groupArgs = (): [] | [string] => {
        // Keep the phone opener selected underneath so Back returns to it.
        if (!sourceChatId && !state.mobile) {
          if (chatId && !place) store.setActiveChatId(chatId)
          if (place !== 'window') state.onOpen()
        }
        if (!sourceChatId || state.mobile) return []
        const bridge = readSessionpageViewRequestBridge()
        if (!bridge?.prepareGroupSession) throw new Error('The session page is not ready to open a group participant')
        cancelGroupRequest.current = bridge.prepareGroupSession(sourceChatId, destination)
        const id = cancelGroupRequest.current.requestId
        return id ? [id] : []
      }
      const clearSentDraft = () => {
        if (chatId && isCurrent()) {
          const latest = current.current.readChats()
          if (latest.drafts?.[chatId] === text) latest.writeDraft(chatId, '')
          const ids = new Set(carried.map(one => one.id))
          latest.setDraftAttachments(chatId, (latest.draftAttachments?.[chatId] ?? []).filter(one => !ids.has(one.id)))
        }
      }
      const finish = () => {
        if (!state.mobile && isCurrent()) requestComposerEntryFocus(purpose ? null : `session:${destination.sessionId}`)
        if (purpose && chatId && isCurrent()) hostOwnedAgentResources(state.ownerId, chatId, destination)
        if (!isCurrent()) superseded()
        else receipt?.resolve?.()
      }
      if (isPlainSidebarOpen(state.mobile, place, sourceChatId, purpose, file, text, carried.length)) {
        const [{ machineCodec }, { raiseWindowOf }] = await Promise.all([import('@renderer/lib/machine-routing'), import('@renderer/app/screen-layout-actions')])
        if (!isCurrent()) return superseded()
        const content = target.kind === 'local'
          ? { kind: 'session' as const, projectId: target.projectId, sessionId: target.sessionId }
          : { kind: 'session' as const, projectId: machineCodec(target.deviceId).inbound(target.session.projectId), sessionId: target.session.conversationId }
        if (raiseWindowOf(content)) { finish(); return }
      }
      const requestArgs = groupArgs()
      if (place === 'window') {
        const [{ machineCodec }, { openInWindow }] = await Promise.all([import('@renderer/lib/machine-routing'), import('@renderer/app/screen-layout-actions')])
        openInWindow(target.kind === 'local'
          ? { kind: 'session', projectId: target.projectId, sessionId: target.sessionId }
          : { kind: 'session', projectId: machineCodec(target.deviceId).inbound(target.session.projectId), sessionId: target.session.conversationId })
      } else if (text || carried.length) {
        const row = target.kind === 'remote' ? target : { session: { conversationId: target.sessionId, projectId: target.projectId } as import('@gugu/session-core/session-record/contract').SessionpageSessionSummary }
        const handed = composeSessionDraft(row, text, state.mobile, carried.map(one => one.file), ...requestArgs)
        if (state.mobile) receipt?.shown?.()
        await handed
        clearSentDraft()
      } else if (state.mobile && target.kind === 'remote') {
        window.dispatchEvent(new CustomEvent(APP_SHOW_SESSION_EVENT, { detail: { deviceId: target.deviceId, session: target.session } }))
        receipt?.shown?.()
      } else {
        const { sessionId, projectId } = destination
        await openTarget({ kind: 'session', sessionId, projectId,
          ...(target.kind === 'remote' && { deviceId: target.deviceId }), ...(place === 'beside' && { beside: true }) }, ...requestArgs)
        if (file) await openFileInSession(target, file, !!sourceChatId)
        await openDetailsOf(target, purpose, state.mobile, isCurrent)
      }
      finish()
    }).catch(error => {
      if (isLatest()) cancelGroupRequest.current?.()
      if (purpose && chatId && isLatest()) resumeOwnedAgentResources(state.ownerId, chatId)
      const missing = isCurrent() && isMissingConversation(error)
      if (receipt?.missing && missing) receipt.missing(error)
      else if (receipt?.reject) receipt.reject(error)
      // Its row is what the person chose: its block says there is nothing to open (OwnedAgentChatBoundary). A phone draws no blocks.
      else if (missing && chatId && !sourceChatId && !state.mobile) void showBlockOf(chatId, place, state.onOpen, isCurrent)
      else if (isCurrent()) notify({ tier: 'error', title: messageForUser(error) })
    })
    return true
  }, [])
  // A retired assistant's DM is an archive read as a chat (its conversation and files stay), not a 1:1 with an agent.
  useEffect(() => installOwnedAgentEntry({ open, owns: id => id !== current.current.assistantId && isOwnedAgent(current.current.readChats().identitiesById[id], current.current.ownerId) }), [open, input.ownerId])
  return open
}
