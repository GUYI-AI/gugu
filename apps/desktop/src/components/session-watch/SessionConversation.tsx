import { VoiceCallEntry } from '@renderer/features/sessions/voice-call/voice-call-control'
import { useObserver } from 'mobx-react-lite'
import { hostNow } from '@/lib/devices/hostClocks'
import { AnnotationTray } from '@renderer/features/sessions/annotations/annotation-tray'
import { refuseLink, refuseUnopenableLink } from '@renderer/lib/open-web-link'
import { annotatedSend, sessionAnnotations } from '@renderer/features/sessions/annotations/session-annotations'
import { annotationImageId, currentAnnotationImages, isAnnotationImage, prepareAnnotationImages } from '@renderer/features/sessions/annotations/annotation-images'
import { useAttachmentFileSelection } from '@/hooks/useAttachmentFileSelection'
import { useRejectedSessionInputCommands } from '@/hooks/useRejectedSessionInputCommands'
import { registerNativeComposer } from '@/lib/nativeComposerHandoff'
import { useNativeConversationRead } from '@/hooks/useNativeConversationRead'
import { useConversationVisibility } from '@/components/chat/useConversationVisibility'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { TurnAnnotation } from '@gugu/session-core/acp/client'
import { PhoneSessionDraftRecovery } from '../../mobile/local-agent/PhoneSessionDraftRecovery'
import { usePhoneInterruptedRetry } from './usePhoneInterruptedRetry'
import { machineAppVersion, machineRpc } from './sessionpage-rpc'
import { sessionTimelineClient, readConversationFile } from '@/components/session-watch/sessionTimelineClient'
import type { ChatCommands, ChatView } from '@gugu/session-chat-ui'
import type { ComposerAttachment, PromptEditorRef } from '@gugu/session-ui/react/components'
import { MessageProvider } from '@gugu/session-ui/react/components'
import { SessionUiTheme } from '@/components/sessionpage/SessionUiTheme'
import { appendToDraft } from '@/store/chatContext'
import { useLocale } from '@/i18n'
import type { ExistingSessionModel } from './CreateTarget'
import { CONTEXT_COMMAND } from '@gugu/session-core/acp/commands'
import { useMobileSlashMenu } from './useMobileSlashMenu'
import { matchesAdvertisedCommand, workSlashCommand } from './mobile-slash-menu'
import { useTheme } from '@/store/theme'
import { useSessionConversationDraft } from './use-session-conversation-draft'
import { cancelWaitingInput } from '@/lib/agents/cancelWaitingInput'
import { useMobileShell } from '@/hooks/useMobileShell'
import { useConversationQueue } from '@/components/chat/useConversationQueue'
import { phoneManualHostPrompts, phoneWaitingReceipts } from './phone-input-queue'
import { SessionTranscriptView } from '@/components/assistant-ui/session-transcript-view.aui'
import { AgentConversationComposer } from '@renderer/lib/chat/agent-conversation-view'
import { useDraftAttachmentPreview } from '../chat/useDraftAttachmentPreview'
import { useComposerFileUploads } from '@renderer/features/sessions/acp/use-composer-file-uploads'
import { registerPastedScreenshot } from '@/lib/pastedScreenshot'
import { sendsCompressed } from '@/lib/files/compressImage'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import type { SettlementResponse, SessionpageSessionRespondResult, SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { withFileLinkLines } from '@gugu/core/shared/ui/fileLinkLines'
import { chatService } from '@/lib/chat'
import { useAuth } from '@/store/auth'
import { getRendererSession } from '@/lib/sessionPublication'
import { agentFolderChat } from '@/lib/sessionConversation'
import type { AgentWatchTimeline } from './agent-watch-store'
import type { PendingSend } from './pending-sends'
import { stopBackgroundTask } from './sessionpage-rpc'
import { ConversationSettlements } from '@/components/chat/ConversationSettlements'
import { useSettlementApproval } from '@/components/chat/settlement-approval'
import { PASSWORD_ASK_REJECT } from '@gugu/core/shared/passwordBetaProtocol'
import { PasswordRequestDock } from '@/session/renderer/features/apps/session-password-request'
import { useConversationOptions } from '@/components/chat/useConversationOptions'
import { useOpenedOutputOpener } from './opened-output-opener'
import { sessionWorkingCopyReader } from '@/components/appSlot/phone-working-copy-file'
import { dismissSubagent } from '@renderer/features/sessions/view/subagent-dismissals'
import { usePhoneBackgroundTasks } from './background-tasks'
import { followConversationLink } from '@/lib/followConversationLink'
import { openMessageSender } from '@/lib/openMessageSender'
import { classifyFileLink } from '@gugu/core/shared/ui/guguLink'
import { ComposerToolbarButton, ComposerAttachButton } from '@/components/chat/ComposerAttachButton'
import { useSessionPhoneTray } from '@/components/chat/useSessionPhoneTray'
import { messageForUser } from '@/lib/userFacingError'
import { opensFile, type OpenedFiles } from '@gugu/core/cloud/devices'
import { sessionFlowText } from './session-flow-catalog'
import { messageFailureNotice, type MessageFailureAttempt } from '@/lib/messageFailureNotice'
import { runNativeInputAction } from '@/lib/nativeInputFailureNotice'
import { resendNativeInputByPerson } from '@/lib/nativeInputResend'
import { nativeUserAttachmentCommands } from './native-user-attachments'
import { usePhoneSessionQuotes } from './use-phone-session-quotes'
import { EngineIcon } from '@/components/AgentHarnessIdentity'
import { engineLabel } from '@/lib/usage/engineLabel'
import { useQueuedSessionInputs, useSessionInputAccount } from '@/lib/outbox/kinds/sessionInput'
import type { SessionInput } from '@/lib/sessionInput'
import { projectRejectedSessionInputs } from '@/lib/pendingSessionInput'
import { projectPhonePendingInputs } from './phone-pending-inputs'
import { waitingInQueue } from '@/lib/agents/pendingSessionDeliveries'
import { hostRowPrompts, settledHostRow } from '@/lib/pendingSessionDeliveries'
import { hostEmitsInserts } from '@/lib/agents/hostEmitsInserts'
import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'
import { useSessionLifeView } from './useSessionLifeView'
import { lifeAtRest, type LifeView } from '@/session/shared/core/sessions/session-life'
import type { PendingPrompt } from '@gugu/session-chat-ui'
import { useMarkSeenWhenShown } from '@renderer/features/sessions/hooks/use-mark-seen-when-shown'
import { markNeedsYouSessionSeen } from '@/components/needsYou/useNeedsYouSessions'
import { rendererLogger } from '@/lib/log'

type SessionConversationProps = {
  timeline: AgentWatchTimeline; deviceId: string; sessionId: string; agentName: string; agentUserId?: string | null
  /** The session's project: with it, this page is a place a link can be asked on (`SessionClickPlace`). */
  projectId?: string | null
  /** 这条会话的 harness(claude-code / codex …):输入框里模型左边那颗锁着的标,同桌面会话页。 */
  harness?: string
  draft?: { text: string }; onDraftApplied?: () => void; phoneHost?: boolean
  /** The host's read bit for this task; showing the task clears it, as on the desktop task page. */
  unseen?: boolean
  /** The session is on this computer: read it over IPC (see `machineRpc`). */
  local?: boolean; nativeRecord?: boolean; hostReachable?: boolean; machineLabel?: string
  startupPrompt?: import('@gugu/session-chat-ui').PendingPrompt | null
  sessionRuntime: SessionpageSessionSummary['runtime']; respondingItemId: string | null
  onRespond: (input: SettlementResponse) => Promise<SessionpageSessionRespondResult>; onSend: (text: string, annotations?: TurnAnnotation[]) => Promise<void>
  onBeforeSend?: () => void
  /** Whether its agent opens files (`agentOpensFiles`): none is sent to one that does not, and a long paste stays words. */
  opensFiles?: OpenedFiles
  onVoiceSend?: (text: string, id: string) => Promise<void>
  pendingSends: readonly PendingSend[]; sending: boolean; agentWorking: boolean
  headerRunning?: boolean
  /** A failed timeline read leaves history visible with no confirmed live turn. */
  timelineUnavailable?: boolean
  onStop: () => void; stopping: boolean; footerNotice?: ReactNode; composerControls?: (modelControl: ReactNode, model: ExistingSessionModel) => ReactNode; onLoadOlder: (until?: string) => Promise<void>; onHeldShown?: (itemId: string) => void
  /** The phone's Work controls hold the permissions while their row shows; the key below the draft takes over while it is folded (phone-chat-dock.css). */
  permissionsInWork?: boolean
  onAtBottom?: () => void; emptyNote?: ReactNode
}

type SessionLocation = Pick<SessionConversationProps, 'deviceId' | 'sessionId'> & { local: boolean; phoneHost: boolean }
type SessionSendTarget = Pick<SessionConversationProps, 'deviceId' | 'sessionId' | 'onSend' | 'onBeforeSend'>
type SessionSubmission = { attachments: ReadonlySet<string> }
type SubmissionFailure = { revision: object; attachmentIds: string; notice: ReturnType<typeof messageFailureNotice> }
type InFlightSubmission = RefObject<SessionSubmission | null>
type EditorRef = RefObject<PromptEditorRef | null>
type ConversationDraft = ReturnType<typeof useSessionConversationDraft>
type ConversationOptions = ReturnType<typeof useConversationOptions>
type AttachmentState = ReturnType<typeof useSessionAttachmentState>
type SessionUploads = ReturnType<typeof useComposerFileUploads>
type SessionQuotes = ReturnType<typeof usePhoneSessionQuotes>
type SessionOutputs = ReturnType<typeof useSessionConversationOutputs>
type ComposerQueue = ReturnType<typeof useConversationQueue>
type ReceivedInputs = ReturnType<typeof useSessionReceivedInputs>

function mobileCallState(timeline: AgentWatchTimeline, agentWorking: boolean) {
  return {
    idle: timeline.runtime?.generating === false && !agentWorking && !timeline.runtime.activeTurnId && !timeline.liveReply,
    queued: timeline.queuedPrompts,
    activeTurnId: timeline.runtime?.activeTurnId,
    waiting: Object.values(timeline.settlements).some(item => item.state === 'pending'),
  }
}

/** The phone supplies session data and RPC actions to the same project conversation UI. */
export function SessionConversation({ timeline, deviceId, sessionId, projectId, agentName, agentUserId, harness, draft, onDraftApplied, startupPrompt, phoneHost = false, local = false, nativeRecord = false, hostReachable = true,
  machineLabel, sessionRuntime, respondingItemId, onRespond, onSend, onVoiceSend, pendingSends, sending, agentWorking, opensFiles = 'all',
  onStop, stopping, footerNotice, composerControls, permissionsInWork = false, onLoadOlder, onHeldShown, onAtBottom, emptyNote, onBeforeSend,
  unseen = false, timelineUnavailable = false,
}: SessionConversationProps) {
  const { resolvedLocale } = useLocale()
  const voiceOwnerId = useAuth().user?.id
  const { theme } = useTheme()
  const visibility = useConversationVisibility(true)
  const localClient = local ? sessionTimelineClient(true) : null
  const reading = useNativeConversationRead(deviceId, sessionId, visibility.shown, () => timeline.turns)
  useMarkSeenWhenShown(useMemo(() => ({
    seen: !unseen,
    markSeen: () => {
      markNeedsYouSessionSeen({ deviceId, local, phoneHost, session: { conversationId: sessionId } }).catch((error: unknown) => {
        rendererLogger('session/read').warn({ sessionId, error: String(error) }, 'The shown task could not be marked read')
      })
    },
  }), [unseen, deviceId, local, phoneHost, sessionId]), visibility.shown)
  const view = useRef<ChatView | null>(null)
  const workView: NonNullable<ExistingSessionModel['workView']> = useRef(null)
  // Loading and empty notes go over the messages, under the composer — as the desktop session page draws its loading.
  const [overlay, setOverlay] = useState<HTMLElement | null>(null)
  const [dismissals, setDismissals] = useState(0)
  const [backgroundError, setBackgroundError] = useState<string | null>(null)
  const editor = useRef<PromptEditorRef | null>(null)
  const submissionFailures = useRef(new Map<string, SubmissionFailure>())
  const inFlight = useRef<SessionSubmission | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const sendTarget = useRef({ deviceId, sessionId, onSend, onBeforeSend })
  sendTarget.current = { deviceId, sessionId, onSend, onBeforeSend }
  const mobile = useMobileShell()
  const composerDraft = useSessionConversationDraft(deviceId, sessionId, hasNativeOfflineDraft(mobile, nativeRecord, local, phoneHost), editor)
  const { text: draftText, setText: setDraftText } = composerDraft
  const annotationDraft = sessionAnnotations.forSession(sessionId)
  const annotationItems = useObserver(() => annotationDraft.items)
  const attachmentState = useSessionAttachmentState(deviceId, sessionId)
  const { attachments, setAttachments } = attachmentState
  useApplySessionDraft(editor, draft, onDraftApplied, draftText, setDraftText)
  const options = useConversationOptions(sessionRuntime === 'pty' ? null : { deviceId, sessionId, local, phoneHost, reachable: hostReachable }, harness ? engineLabel(harness) : agentName, mobile)
  const slash = useConversationSlash(mobile, phoneHost, sessionRuntime,
    { deviceId, sessionId, local, reachable: hostReachable, harness, projectId })
  const workOwnsPermissions = composerWorkControlsPermissions(mobile, permissionsInWork, composerControls, options)
  const { senderInputs, life, draftKey, queue } = useSessionComposerQueue(timeline,
    { deviceId, sessionId, local, phoneHost, hostReachable, pendingSends, steers: options.steers })
  const quotes = usePhoneSessionQuotes({ deviceId, sessionId, timeline, draftText, setDraftText, queue: queue.props, onLoadOlder, editor, view })
  const receiveEditor = useReceiveSessionEditor(editor, draftText, quotes.composer.queuedPromptEdit)
  const { uploads, draftPreview } = useSessionAttachmentUploads({ agentUserId, deviceId, sessionId,
    draftKey, shown: visibility.shown, mobile }, editor, inFlight, setAttachments)
  const { addFiles, changeAttachments } = sessionAttachmentActions(attachmentState, uploads, mobile)
  const phoneTray = useSessionPhoneTray({ mobile, enabled: mobile && visibility.shown && !sending && !stopping && !quotes.composer.queuedPromptEdit,
    shown: visibility.shown, session: JSON.stringify([deviceId, sessionId]), editor, fileInput: input, addFiles,
    draft: { files: attachments.flatMap(item => uploads.draftFile(item.id) ?? []), remove: file => changeAttachments(attachments.filter(item => uploads.draftFile(item.id) !== file)) } })
  useConversationComposerHandoff(sessionId, visibility.shown, editor, { addFiles, setDraftText, draftText })
  const send = sessionSubmit({ deviceId, sessionId, onSend, onBeforeSend, sending, stopping, opensFiles },
    { inFlight, submissionFailures, sendTarget, composerDraft, attachmentState, uploads, annotationDraft, quotes, resolvedLocale, view, slash })
  const submit = async (value: string) => {
    const command = slash.query && workSlashCommand(value)
    if (!command || !workView.current) return send(value)
    if (workSlashCommand(editor.current?.getText() ?? '')) editor.current?.clear()
    workView.current(command)
  }
  const recoveryComposer = useSessionDraftRecovery(composerDraft, attachments)
  const outputs = useSessionConversationOutputs(deviceId, sessionId, local, setDraftText)
  const { openFile, handlers: outputHandlers } = outputs
  const background = usePhoneBackgroundTasks(deviceId, sessionId, timeline.turns, dismissals, !phoneHost, timeline.subagents, local, timeline.runtime)
  // A phone-host job keeps no timeline of the messages its host holds.
  const emitsInserts = hostEmitsInserts(phoneHost ? null : sessionRuntime, local ? { local: true } : { appVersion: machineAppVersion(deviceId) })
  const { placeableLife, waiting, projectedInputs, pendingPrompt } = useSessionPendingPrompts(
    timeline, sessionId, senderInputs, life.view, startupPrompt, emitsInserts)
  const turns = timeline.turns
  // One its host refused is drawn by its own row, with why and its resend, ❌ by this page's first copy as still going.
  const goingSends = useMemo(() => pendingSends.filter(send => !senderInputs.some(input => input.id === send.id && input.admission === 'rejected')), [pendingSends, senderInputs])
  const { received, lifeView, pendingMessages } = useSessionReceivedInputs(
    timeline, { sessionId, phoneHost }, { life, placeableLife, waiting, goingSends, projectedInputs, senderInputs, emitsInserts })
  const commands = useSessionTranscriptCommands(
    { deviceId, sessionId, projectId, local, phoneHost, nativeRecord, agentUserId, agentName, onStop, onHeldShown },
    { hostReachable, giveBack: composerDraft.restoreNote, received, lifeView, openFile, outputHandlers, quotes, localClient, setDismissals, setBackgroundError },
  )
  const approval = useSettlementApproval({ sessionId, settlements: timeline.settlements, runtime: sessionRuntime, mobile: true, harness, respond: onRespond, restoreNote: composerDraft.restoreNote })
  const composer = renderSessionComposer(
    { sessionId, deviceId, timeline, sessionRuntime, machineLabel, respondingItemId, onRespond, footerNotice,
      phoneHost, sending, stopping, harness, composerControls, agentWorking, onStop, agentName, opensFiles },
    { approval, mobile, life, backgroundError, recoveryComposer, queue, input, addFiles, quotes, options,
      workOwnsPermissions, workView, slash, composerDraft, attachments, annotationItems,
      receiveEditor, submit, editor, inFlight, uploads, setAttachments, changeAttachments, draftPreview,
      phoneTray },
  )
  return <SessionUiTheme theme={theme}><MessageProvider locale={resolvedLocale} translate={translateSessionMessage}>
    <div ref={visibility.ref} className="relative flex min-h-0 flex-1 flex-col"><SessionTranscriptView uri={sessionId} turns={turns} activeTurnId={timelineUnavailable ? null : timeline.runtime?.activeTurnId} pendingPrompt={pendingPrompt ?? startupPrompt ?? goingSends[0] ?? null} pendingMessages={pendingMessages} mobile commands={commands} backgroundTasks={background}
      onReachStart={quotes.loadOlder} composerContent={composer} shown={visibility.shown} onAtBottomChange={atBottom => { reading.onAtBottomChange(atBottom); if (atBottom) onAtBottom?.() }} onVisibleItems={reading.onVisibleItems} contentOverlay onReady={ready => { view.current = ready; setOverlay(ready.contentOverlay ?? null) }} className="relative min-h-0 flex-1" />
    {overlay ? createPortal(turns.length === 0 ? emptyNote : null, overlay) : null}</div>
    {onVoiceSend ? <VoiceCallEntry mobileOwnerId={voiceOwnerId} key={`${deviceId}/${sessionId}`} sessionId={sessionId} deviceId={deviceId} agentId={agentUserId} agentName={agentName}
        mobileState={mobileCallState(timeline, agentWorking)}
        eligible={visibility.shown && !timelineUnavailable} reachable={hostReachable} turns={timeline.turns} panelRef={visibility.ref} send={onVoiceSend} /> : null}{outputs.panel}{options.confirmation}{draftPreview.panel}
  </MessageProvider></SessionUiTheme>
}

function useConversationSlash(mobile: boolean, phoneHost: boolean, runtime: SessionConversationProps['sessionRuntime'],
  target: NonNullable<Parameters<typeof useMobileSlashMenu>[0]>,
) {
  return useMobileSlashMenu(mobile && !phoneHost && runtime === 'acp' ? target : null)
}

function useSessionAttachmentState(deviceId: string, sessionId: string) {
  const [attachments, setAttachmentState] = useState<ComposerAttachment[]>([])
  const attachmentsRef = useRef(attachments)
  const setAttachments = useCallback((update: ComposerAttachment[] | ((current: ComposerAttachment[]) => ComposerAttachment[])) => {
    const next = typeof update === 'function' ? update(attachmentsRef.current) : update
    attachmentsRef.current = next; setAttachmentState(next)
  }, [])
  const fileSelection = useAttachmentFileSelection(attachments, `${deviceId}/${sessionId}`)
  return { attachments, attachmentsRef, setAttachments, fileSelection }
}

function useApplySessionDraft(editor: EditorRef, draft: SessionConversationProps['draft'],
  onDraftApplied: SessionConversationProps['onDraftApplied'], draftText: string, setDraftText: ConversationDraft['setText'],
) {
  const applied = useRef<typeof draft>(undefined)
  const mirroredText = useRef(draftText)
  // Hydrate before applying an App handoff, so the old mirror cannot overwrite its new text.
  useLayoutEffect(() => {
    const previous = mirroredText.current
    mirroredText.current = draftText
    // Input can advance after this render. Only apply external changes to the document it observed.
    if (editor.current?.getText() === previous && previous !== draftText) editor.current.setText(draftText)
  }, [draftText, editor])
  useEffect(() => {
    if (!draft || applied.current === draft) return
    applied.current = draft
    const next = appendToDraft(editor.current?.getText() ?? draftText, draft.text)
    setDraftText(next)
    editor.current?.setText(next)
    onDraftApplied?.()
  }, [draft, onDraftApplied, draftText, setDraftText, editor])
}

function composerWorkControlsPermissions(mobile: boolean, permissionsInWork: boolean,
  composerControls: SessionConversationProps['composerControls'], options: ConversationOptions,
) {
  const workOwnsPermissions = mobile && permissionsInWork && !!composerControls
    && !!options.props.onPermissionModeChange && Object.keys(options.props.permissionModeOptions ?? {}).length > 0
  return workOwnsPermissions
}

function useSessionComposerQueue(timeline: AgentWatchTimeline,
  { deviceId, sessionId, local, phoneHost, hostReachable, pendingSends, steers }:
    SessionLocation & Required<Pick<SessionConversationProps, 'hostReachable' | 'pendingSends'>>
    & { steers: ConversationOptions['steers'] },
) {
  const senderInputs = useQueuedSessionInputs(sessionId)
  const account = useSessionInputAccount()
  const life = useSessionLifeView(deviceId, sessionId, local, !phoneHost && hostReachable,
    timeline.queuedPrompts.length > 0 || pendingSends.length > 0 || senderInputs.length > 0)
  const draftKey = `${account}/${deviceId}/${sessionId}`
  // The waiting messages are their host's (queued on another surface, or held by a stop); every change goes to it.
  // This surface queues none of its own: a send while the agent works goes in now.
  const queue = useConversationQueue({ deviceId, sessionId, local, phoneHost }, phoneManualHostPrompts(timeline.queuedPrompts, phoneHost), steers)
  return { senderInputs, life, draftKey, queue }
}

function useReceiveSessionEditor(editor: EditorRef, draftText: string,
  edit: SessionQuotes['composer']['queuedPromptEdit'],
) {
  const editorState = useRef({ text: draftText, edit })
  editorState.current = { text: draftText, edit }
  const receiveEditor = useCallback((handle: PromptEditorRef | null) => {
    editor.current = handle
    if (!handle) return
    const initial = editorState.current.edit?.text ?? editorState.current.text
    if (handle.getText() !== initial) handle.setText(initial)
  }, [editor])
  return receiveEditor
}

function useSessionAttachmentUploads(
  { agentUserId, deviceId, sessionId, draftKey, shown, mobile }: Pick<SessionConversationProps, 'agentUserId' | 'deviceId' | 'sessionId'>
    & { draftKey: string; shown: boolean; mobile: boolean },
  editor: EditorRef, inFlight: InFlightSubmission, setAttachments: AttachmentState['setAttachments'],
) {
  // 附件放进这个 agent 的文件夹(agentFolderChat:出生群,否则私聊 —— 与通讯录「发消息」同一个 getOrCreateDM),这一轮带着它们发出去(P3)。
  const uploads = useComposerFileUploads({ setAttachments, translate: translateSessionMessage,
    to: async () => {
      const owner = getRendererSession()?.user.id
      if (!owner) throw new Error('attachments: not signed in')
      const folder = agentFolderChat(sessionId, deviceId)
      if (folder) return { chatId: folder, owner }
      if (!agentUserId) throw Object.assign(new Error('attachments: no agent chat to place them in'), { code: 'task_identity_missing' })
      return { chatId: await chatService.getOrCreateDM(owner, agentUserId), owner }
    } })
  const draftPreview = useDraftAttachmentPreview(draftKey, shown, uploads.draftFile, (id, file, caption, original) => {
    if (inFlight.current) throw new Error(translateSessionMessage('composer.stillSending'))
    uploads.replaceImage(id, original, file, mobile)
    if (caption) editor.current?.insertText(caption, 'end')
  })
  return { uploads, draftPreview }
}

function sessionAttachmentActions({ attachmentsRef, fileSelection, setAttachments }: AttachmentState,
  uploads: SessionUploads, mobile: boolean,
) {
  const addFiles = (files: File[], source?: 'paste' | 'drop') => {
    for (const { id, file } of fileSelection.choose(files)) {
      if (sendsCompressed('agent', source)) registerPastedScreenshot(file)
      void uploads.add({ id, name: file.name, kind: file.type.startsWith('image/') ? 'image' : 'file', mimeType: file.type, hasLocalPreview: mobile }, file)
    }
  }
  const changeAttachments = (visible: ComposerAttachment[]) => {
    const next = [...visible, ...attachmentsRef.current.filter(item => isAnnotationImage(item.id) && item.state !== 'error' && !visible.some(kept => kept.id === item.id))]
    uploads.keepOnly(new Set(next.map(file => file.id)))
    setAttachments(next)
  }
  return { addFiles, changeAttachments }
}

function useConversationComposerHandoff(sessionId: string, shown: boolean, editor: EditorRef,
  { addFiles, setDraftText, draftText }: Pick<ReturnType<typeof sessionAttachmentActions>, 'addFiles'>
    & { setDraftText: ConversationDraft['setText']; draftText: string },
) {
  const handoff = useRef({ addFiles, setDraftText, draftText })
  handoff.current = { addFiles, setDraftText, draftText }
  useEffect(() => {
    if (!shown) return
    return registerNativeComposer(sessionId, value => {
      const target = handoff.current
      target.addFiles(value.files ?? [])
      const next = appendToDraft(editor.current?.getText() ?? target.draftText, value.text)
      target.setDraftText(next); editor.current?.setText(next)
    })
  }, [sessionId, shown, editor])
}

function sessionSubmit(target: SessionSendTarget & Pick<SessionConversationProps, 'sending' | 'stopping'> & { opensFiles: OpenedFiles },
  { inFlight, submissionFailures, sendTarget, composerDraft, attachmentState, uploads, annotationDraft, quotes, resolvedLocale, view, slash }: {
    inFlight: InFlightSubmission
    submissionFailures: RefObject<Map<string, SubmissionFailure>>
    sendTarget: RefObject<SessionSendTarget>
    composerDraft: ConversationDraft
    attachmentState: AttachmentState
    uploads: SessionUploads
    annotationDraft: ReturnType<typeof sessionAnnotations.forSession>
    quotes: SessionQuotes
    resolvedLocale: ReturnType<typeof useLocale>['resolvedLocale']
    view: RefObject<ChatView | null>
    slash: ReturnType<typeof useMobileSlashMenu>
  },
) {
  const { deviceId, sessionId, sending, stopping, opensFiles } = target
  const { attachments, attachmentsRef, setAttachments } = attachmentState
  const currentSendTarget = () => conversationSendTarget(sendTarget.current, target)
  const checkBeforeSend = (attempt: MessageFailureAttempt) => checkSessionSend(currentSendTarget, attempt, opensFiles, attachmentsRef.current)
  const submit = async (value: string) => {
    if (sending || stopping || inFlight.current) return
    const annotated = annotationDraft.items
    const retained = currentAnnotationImages(annotated, attachmentsRef.current)
    uploads.keepOnly(new Set(retained.map(item => item.id))); setAttachments(retained)
    prepareAnnotationImages(annotated, uploads)
    const ownerId = getRendererSession()?.user.id
    const scope = JSON.stringify([ownerId, deviceId, sessionId])
    const revision = composerDraft.revisionOf()
    const attachmentIds = JSON.stringify(attachments.map(file => file.id))
    const failure = submissionFailure(submissionFailures.current, scope, revision, attachmentIds, ownerId, deviceId, sessionId)
    const attempt = failure.notice.begin()
    if (!checkBeforeSend(attempt)) return
    // Keep the source for the next ordinary message when this submission is a known command.
    const quote = slash.query && (CONTEXT_COMMAND.test(value) || matchesAdvertisedCommand(value, slash.advertised)) ? null : quotes.quote.take()
    const submission = { attachments: new Set(attachmentsRef.current.map(file => file.id)) }
    inFlight.current = submission
    try {
      // A file that did not go in says so on its chip: the turn is not sent without it. One still going in goes with it.
      if (uploads.failed([...submission.attachments])) return
      const sentAttachments = attachmentsRef.current.filter(file => submission.attachments.has(file.id))
      const fileOf = await uploads.handOver(sentAttachments.map(file => file.id))
      const files = sentAttachments.flatMap(file => fileOf.get(file.id) ?? [])
      const { text, annotations } = annotatedSend(value, annotated, resolvedLocale)
      if (!(text || files.length || annotations)) return
      try {
        // A later reader gesture supersedes this local send, including while its commit waits.
        view.current?.setScrollMode({ kind: 'tail' })
        // The words carry the files' links (`fileLinkLines`): drawn from here, put in the agent's folder as the turn goes.
        await currentSendTarget().onSend(withFileLinkLines(quotes.quote.prompt(text, quote), files), annotations)
        if (getRendererSession()?.user.id !== ownerId) return
        completeSessionSubmission({
          failure, attempt, scope, failures: submissionFailures.current, quotes, quote, annotationDraft, annotated,
          composerDraft, value, setAttachments, sentAttachments, uploads,
        })
      } catch (error) {
        if (getRendererSession()?.user.id !== ownerId) return
        reportSendFailure(error, attempt)
      }
    } finally {
      if (inFlight.current === submission) inFlight.current = null
    }
  }
  return submit
}

function conversationSendTarget(current: SessionSendTarget, original: SessionSendTarget) {
  // An upload keeps the conversation where this submission began.
  return current.deviceId === original.deviceId && current.sessionId === original.sessionId ? current : { onSend: original.onSend, onBeforeSend: original.onBeforeSend }
}

function reportSendFailure(error: unknown, attempt: MessageFailureAttempt) {
  return attempt.failed({ title: translateSessionMessage('acpFailure.sendMessage'), description: messageForUser(error), variant: 'destructive' })
}

function checkSessionSend(currentSendTarget: () => Pick<SessionSendTarget, 'onSend' | 'onBeforeSend'>, attempt: MessageFailureAttempt, opened: OpenedFiles, attachments: readonly ComposerAttachment[]) {
  try {
    if (attachments.some(({ name, mimeType }) => !opensFile(opened, { name, type: mimeType }))) throw new Error(sessionFlowText(opened === 'text' ? 'errors.phoneReadsTextOnly' : 'errors.phoneReadsNoFiles'))
    currentSendTarget().onBeforeSend?.()
    return true
  }
  catch (error) {
    reportSendFailure(error, attempt)
    return false
  }
}

function submissionFailure(failures: Map<string, SubmissionFailure>, scope: string, revision: object, attachmentIds: string,
  ownerId: string | undefined, deviceId: string, sessionId: string,
) {
  let failure = failures.get(scope)
  if (!failure || failure.revision !== revision || failure.attachmentIds !== attachmentIds) {
    failure = { revision, attachmentIds, notice: messageFailureNotice(['acp', JSON.stringify([ownerId, deviceId]), sessionId, crypto.randomUUID()]) }
    failures.set(scope, failure)
  }
  return failure
}


function completeSessionSubmission(
  { failure, attempt, scope, failures, quotes, quote, annotationDraft, annotated, composerDraft, value, setAttachments, sentAttachments, uploads }: {
    failure: SubmissionFailure
    attempt: MessageFailureAttempt
    scope: string
    failures: Map<string, SubmissionFailure>
    quotes: SessionQuotes
    quote: ReturnType<SessionQuotes['quote']['take']>
    annotationDraft: ReturnType<typeof sessionAnnotations.forSession>
    annotated: Parameters<typeof annotatedSend>[1]
    composerDraft: ConversationDraft
    value: string
    setAttachments: AttachmentState['setAttachments']
    sentAttachments: ComposerAttachment[]
    uploads: SessionUploads
  },
) {
  quotes.quote.sent(quote)
  if (attempt.succeeded() && failures.get(scope) === failure) failures.delete(scope)
  annotationDraft.submitted(annotated)
  composerDraft.committed(value)
  setAttachments(current => current.filter(file => !sentAttachments.some(sent => sent.id === file.id)))
  for (const file of sentAttachments) uploads.forget(file.id)
}

function useSessionDraftRecovery(composerDraft: ConversationDraft, attachments: ComposerAttachment[]) {
  const recoveryState = useRef({ text: composerDraft.text, attachments })
  recoveryState.current = { text: composerDraft.text, attachments }
  const recoveryComposer = useMemo(() => ({ getState: () => recoveryState.current, setText: composerDraft.setText }), [composerDraft.setText])
  return recoveryComposer
}

function useSessionConversationOutputs(deviceId: string, sessionId: string, local: boolean,
  setDraftText: ConversationDraft['setText'],
) {
  const quoteOutput = useCallback((text: string) => setDraftText(value => appendToDraft(value, text)), [setDraftText])
  const readOutput = useCallback((input: Parameters<typeof readConversationFile>[2]) => readConversationFile(true, deviceId, input), [deviceId])
  const readWorkingCopy = useMemo(() => sessionWorkingCopyReader({ id: sessionId, deviceId }), [sessionId, deviceId])
  const outputs = useOpenedOutputOpener({ deviceId, sessionId, onQuote: quoteOutput, readFileChunk: local ? readOutput : undefined, readWorkingCopy })
  return outputs
}

function useSessionPendingPrompts(timeline: AgentWatchTimeline, sessionId: string, senderInputs: readonly SessionInput[],
  lifeView: LifeView | null, startupPrompt: SessionConversationProps['startupPrompt'], emitsInserts: boolean,
) {
  const nativeTurns = timeline.turns
  const pendingInput = useRef<{ sessionId: string; prompts: readonly PendingPrompt[] }>({ sessionId, prompts: [] })
  // A message waiting in the queue above the composer is drawn there, not in the conversation, until it goes.
  const tail = nativeTurns.at(-1)
  const placeableLife = useMemo(() => withoutWaiting(lifeView, tail), [lifeView, tail])
  // Drawn in the queue from here, whatever drew it in the conversation before (a stop held it after it went).
  const waiting = useMemo(() => waitingIds(lifeView, tail), [lifeView, tail])
  const hostInputs = useMemo(() => sessionHostInputs(placeableLife?.pending.items, timeline.queuedPrompts),
    [placeableLife?.pending.items, timeline.queuedPrompts])
  const atRest = lifeView !== null && lifeAtRest(lifeView)
  const projectedInputs = useMemo(() => projectPhonePendingInputs(pendingInput.current.sessionId === sessionId ? pendingInput.current.prompts : [],
    senderInputs, hostInputs, nativeTurns, emitsInserts, atRest).filter(input => !waiting.has(input.id)), [sessionId, senderInputs, hostInputs, nativeTurns, waiting, emitsInserts, atRest])
  const projectedInput = projectedInputs[0]
  const pendingPrompt = projectedInput && startupPrompt?.id === projectedInput.id
    ? { ...projectedInput, starting: startupPrompt.starting } : projectedInput
  pendingInput.current = { sessionId, prompts: projectedInputs }
  return { placeableLife, waiting, projectedInputs, pendingPrompt }
}

function sessionHostInputs(pending: LifeView['pending']['items'] | undefined, queued: AgentWatchTimeline['queuedPrompts']) {
  const inputs = [...(pending ?? [])]
  for (const receipt of phoneWaitingReceipts(queued)) if (!inputs.some(input => input.messageId === receipt.messageId)) inputs.push(receipt)
  return inputs
}

function useSessionReceivedInputs(timeline: AgentWatchTimeline,
  { sessionId, phoneHost }: Pick<SessionLocation, 'sessionId' | 'phoneHost'>,
  { life, placeableLife, waiting, goingSends, projectedInputs, senderInputs, emitsInserts }: {
    life: ReturnType<typeof useSessionLifeView>
    placeableLife: LifeView | null
    waiting: ReadonlySet<string>
    goingSends: readonly PendingSend[]
    projectedInputs: ReturnType<typeof useSessionPendingPrompts>['projectedInputs']
    senderInputs: readonly SessionInput[]
    /** The host draws the messages it holds in the timeline (`hostEmitsInserts`): the page draws none of its rows. */
    emitsInserts: boolean
  },
) {
  const nativeTurns = timeline.turns
  // Commands read the host view at click time; a new view must not republish them (see `commands`).
  const lifeView = useRef(life.view)
  lifeView.current = life.view
  // Phone-host jobs expose their waiting envelope through the existing native queue snapshot.
  const phonePending = useMemo(() => phoneHost ? phonePendingView(sessionId, timeline.queuedPrompts) : null,
    [phoneHost, sessionId, timeline.queuedPrompts])
  const receivedInputs = useMemo(() => emitsInserts ? [] : hostRowPrompts(phonePending ?? placeableLife, nativeTurns, undefined, timeline.hasOlder)
    .filter(input => !waiting.has(input.id)), [emitsInserts, phonePending, placeableLife, nativeTurns, timeline.hasOlder, waiting])
  const received = useRef<{ inputs: readonly PendingPrompt[] }>({ inputs: [] })
  received.current = { inputs: receivedInputs }
  const pendingMessages = useMemo(() => [...receivedInputs, ...projectedInputs.slice(1), ...projectRejectedSessionInputs(senderInputs, nativeTurns), ...goingSends.slice(1).map(send => ({
    ...send, held: true, delivery: { state: 'sending' as const },
  }))], [receivedInputs, projectedInputs, goingSends, senderInputs, nativeTurns])
  return { received, lifeView, pendingMessages }
}

function phonePendingView(sessionId: string, queued: AgentWatchTimeline['queuedPrompts']): LifeView {
  return { sessionId, version: 0, kind: 'ready', stage: null, hold: null, failure: null, lastExit: null, nativeSession: null,
    pending: { count: queued.length, items: queued.flatMap((input, seq) => readDeliveryEnvelope(input.text)
      ? [{ seq, messageId: input.id, text: input.text, preview: input.text, kind: 'session-direct' as const, state: 'queued' as const, failure: null }] : []) } }
}

function useSessionUserAttachments(deviceId: string, local: boolean, openFile: SessionOutputs['openFile']) {
  const userAttachments = useMemo(() => nativeUserAttachmentCommands({
    readImage: async attachmentId => {
      const result = await machineRpc(deviceId, local).sessionTimeline.sessionNativeAttachment({ attachmentId })
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    readPathImage: async path => {
      const result = await machineRpc(deviceId, local).app.readUserImageDataUrl(path)
      if (!result.success) throw new Error(result.error)
      return result.dataUrl
    },
    openFile: openFile,
  }), [deviceId, local, openFile])
  return userAttachments
}

function useSessionTranscriptCommands(
  { deviceId, sessionId, projectId, local, phoneHost, nativeRecord, agentUserId, agentName, onStop, onHeldShown }:
    SessionLocation & { nativeRecord: boolean } & Pick<SessionConversationProps, 'projectId' | 'agentUserId' | 'agentName' | 'onStop' | 'onHeldShown'>,
  { hostReachable, giveBack, received, lifeView, openFile, outputHandlers, quotes, localClient, setDismissals, setBackgroundError }: {
    hostReachable: boolean | undefined
    giveBack: ConversationDraft['restoreNote']
    received: ReceivedInputs['received']
    lifeView: ReceivedInputs['lifeView']
    openFile: SessionOutputs['openFile']
    outputHandlers: SessionOutputs['handlers']
    quotes: SessionQuotes
    localClient: ReturnType<typeof sessionTimelineClient> | null
    setDismissals: (update: (previous: number) => number) => void
    setBackgroundError: (value: string | null) => void
  },
) {
  const rejectedInputCommands = useRejectedSessionInputCommands(sessionId)
  const giveBackNow = useRef(giveBack)
  giveBackNow.current = giveBack
  const phoneRetryCommands = usePhoneInterruptedRetry(phoneHost, deviceId, sessionId)
  const userAttachments = useSessionUserAttachments(deviceId, local, openFile)
  // Publishing new commands remeasures every Solid transcript row. Editing a
  // phone draft must not rebuild the history before its outbox commit can run.
  const commands = useMemo<ChatCommands>(() => {
    // On the desktop what is clicked here is asked on this session's page: a file opens beside it.
    const page = phoneHost || !projectId ? null : { kind: 'session' as const, projectId, sessionId }
    return ({
    ...rejectedInputCommands,
    ...phoneRetryCommands,
    onRetrySend: id => retrySessionConversationInput(id, { deviceId, sessionId, local },
      received.current.inputs, lifeView.current, rejectedInputCommands),
    canDiscardSend: id => !!rejectedInputCommands.canDiscardSend?.(id) || settledHostRow(lifeView.current, id),
    onDiscardSend: id => {
      if (rejectedInputCommands.canDiscardSend?.(id)) return rejectedInputCommands.onDiscardSend?.(id)
      void runNativeInputAction(sessionId, id, local ? null : deviceId, () => machineRpc(deviceId, local).sessions.lifeDiscard(sessionId, id))
    },
    ...(hostReachable === false ? {} : { onCancelSend: (id: string) => {
      const row = lifeView.current?.pending.items.find(item => item.messageId === id)
      if (row) void cancelWaitingInput({ id, text: row.text, discard: () => machineRpc(deviceId, local).sessions.lifeDiscard(sessionId, id), giveBack: giveBackNow.current })
    } }),
    ...(nativeRecord && !phoneHost ? userAttachments : { onViewAttachment: userAttachments.onViewAttachment }),
    classifyLink: classifyFileLink,
    onOpenWebLink: href => refuseUnopenableLink(href),
    onUnopenableLink: () => refuseLink(null),
    onOpenLink: href => followConversationLink(href, page), conversationPage: () => page, onOpenSender: openMessageSender,
    onOpenFile: ({ path, source }) => openFile(path, source),
    // The session's turns are stamped on its machine's clock: time them on that clock (`@@@host-clock`).
    readToolImage: async (itemId, index) => {
      const result = await machineRpc(deviceId, local).sessionTimeline.sessionToolImageRead({ conversationId: sessionId, itemId, index })
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    conversationClock: () => hostNow(local ? null : deviceId),
    conversationAgentSession: () => sessionId, conversationAgentUserId: () => agentUserId ?? null, readConversationFile: input => readConversationFile(local, deviceId, input),
    ...quotes.commands,
    onDismissBackgroundTask: ({ entryId }) => { dismissSubagent(sessionId, entryId); setDismissals(value => value + 1) },
    ...outputHandlers, conversationAgentName: () => agentName, onStop, onHeldShown,
    onStopBackgroundTask: ({ stopId }) => {
      setBackgroundError(null)
      void (localClient?.stopBackgroundTask ?? stopBackgroundTask)(deviceId, sessionId, stopId).catch(error => setBackgroundError(messageForUser(error)))
    },
  }) }, [rejectedInputCommands, phoneRetryCommands, nativeRecord, phoneHost, userAttachments, openFile, outputHandlers, sessionId, projectId, agentUserId, quotes.commands, deviceId, local, localClient, agentName, onStop, onHeldShown, received, lifeView, setDismissals, setBackgroundError, hostReachable])
  return commands
}

function retrySessionConversationInput(id: string, { deviceId, sessionId, local }: Omit<SessionLocation, 'phoneHost'>,
  inputs: readonly PendingPrompt[], view: LifeView | null, rejectedInputCommands: ReturnType<typeof useRejectedSessionInputCommands>,
) {
  const input = inputs.find(input => input.id === id && (input.delivery?.state === 'unknown' || (input.delivery?.state === 'failed' && settledHostRow(view, id))))
  if (!input) return rejectedInputCommands.onRetrySend?.(id)
  if (input.delivery?.retryable) void resendNativeInputByPerson(sessionId, id, local ? null : deviceId,
    options => machineRpc(deviceId, local).sessions.lifeRetryUnknown(sessionId, id, options))
}

function renderWorkComposerHeader(modelControl: ReactNode, composerControls: NonNullable<SessionConversationProps['composerControls']>,
  options: ConversationOptions, workOwnsPermissions: boolean, workView: ExistingSessionModel['workView'],
) {
  return composerControls(modelControl, { workView,
        options: options.props.modelOptions, selected: options.props.selectedModel, onPick: options.props.onModelChange, onOpen: options.props.onModelMenuOpen,
        effortOptions: options.props.effortOptions, selectedEffort: options.props.selectedEffort, defaultEffort: options.props.defaultEffort,
        onEffortChange: options.props.onEffortChange, fastMode: options.props.fastMode, onFastModeChange: options.props.onFastModeChange,
        fastModePending: options.fastModePending,
        ...(workOwnsPermissions ? { permissionModeOptions: options.props.permissionModeOptions,
          detachedPermissionLabel: options.props.detachedPermissionLabel, selectedPermissionMode: options.props.selectedPermissionMode, onPermissionModeChange: options.props.onPermissionModeChange } : {}),
      })
}

/** The host's queue, then its rows waiting that its queue feed does not carry yet (or sent, this page not able to place
 * them yet; locked). */
function sessionComposerPrompts(queued: ComposerQueue['props']['queuedPrompts'],
  life: LifeView | null, tail: AgentWatchTimeline['turns'][number] | undefined) {
  const sent = (life?.pending.items ?? []).filter(row => waitingInQueue(life, row, tail) && !queued.some(prompt => prompt.id === row.messageId))
  return [...queued, ...sent.map(row => ({ id: row.messageId, text: row.text, origin: 'manual' as const, locked: true }))]
}

function canSubmitSessionComposer(sending: boolean, stopping: boolean, text: string, attachments: readonly ComposerAttachment[], annotationCount: number) {
  // A failed file holds the message back (sessionSubmit), so the button says so.
  if (attachments.some(file => file.state === 'error')) return false
  return !sending && !stopping && (!!text.trim() || attachments.length > 0 || annotationCount > 0)
}

function sessionComposerAnnotationTray(sessionId: string, count: number,
  { submit, editor, composerDraft, sending, stopping, quotes, inFlight, uploads, setAttachments }: {
    submit: ReturnType<typeof sessionSubmit>
    editor: EditorRef
    composerDraft: ConversationDraft
    sending: boolean
    stopping: boolean
    quotes: SessionQuotes
    inFlight: InFlightSubmission
    uploads: SessionUploads
    setAttachments: AttachmentState['setAttachments']
  },
) {
  return count ? <AnnotationTray conversation={{ kind: 'session', sessionId }} onSend={() => { void submit(editor.current?.getText() ?? composerDraft.text) }} enabled={!sending && !stopping && !quotes.composer.queuedPromptEdit}
    onRemove={id => { if (!inFlight.current) { const imageId = annotationImageId(id); uploads.forget(imageId); setAttachments(current => current.filter(file => file.id !== imageId)) } }} /> : null
}

function renderSessionComposer(
  { sessionId, deviceId, timeline, sessionRuntime, machineLabel, respondingItemId, onRespond, footerNotice,
    phoneHost, sending, stopping, harness, composerControls, agentWorking, onStop, agentName, opensFiles }: Pick<SessionConversationProps,
    'sessionId' | 'deviceId' | 'timeline' | 'sessionRuntime' | 'machineLabel' | 'respondingItemId' | 'onRespond' | 'footerNotice'
    | 'sending' | 'stopping' | 'harness' | 'composerControls' | 'agentWorking' | 'onStop' | 'agentName'> & { phoneHost: boolean; opensFiles: OpenedFiles },
  { approval, mobile, life, backgroundError, recoveryComposer, queue, input, addFiles, quotes, options,
    workOwnsPermissions, workView, slash, composerDraft, attachments, annotationItems,
    receiveEditor, submit, editor, inFlight, uploads, setAttachments, changeAttachments, draftPreview, phoneTray }: {
    approval: ReturnType<typeof useSettlementApproval>
    mobile: boolean
    life: ReturnType<typeof useSessionLifeView>
    backgroundError: string | null
    recoveryComposer: ReturnType<typeof useSessionDraftRecovery>
    queue: ComposerQueue
    input: RefObject<HTMLInputElement | null>
    addFiles: ReturnType<typeof sessionAttachmentActions>['addFiles']
    quotes: SessionQuotes
    options: ConversationOptions
    workOwnsPermissions: boolean
    workView: ExistingSessionModel['workView']
    slash: ReturnType<typeof useMobileSlashMenu>
    composerDraft: ConversationDraft
    attachments: ComposerAttachment[]
    annotationItems: Parameters<typeof annotatedSend>[1]
    receiveEditor: ReturnType<typeof useReceiveSessionEditor>
    submit: ReturnType<typeof sessionSubmit>
    editor: EditorRef
    inFlight: InFlightSubmission
    uploads: SessionUploads
    setAttachments: AttachmentState['setAttachments']
    changeAttachments: ReturnType<typeof sessionAttachmentActions>['changeAttachments']
    draftPreview: ReturnType<typeof useDraftAttachmentPreview>
    phoneTray: ReturnType<typeof useSessionPhoneTray>
  },
) {
  return <>
    <ConversationSettlements sessionId={sessionId} settlements={timeline.settlements} runtime={sessionRuntime} mobile machine={machineLabel} busyItemId={respondingItemId} respond={onRespond} />
    {footerNotice}
    {backgroundError ? <div role="alert">{backgroundError}</div> : null}
    {life.error ? <div role="alert">{life.error}</div> : null}
    {phoneHost ? <PhoneSessionDraftRecovery deviceId={deviceId} sessionId={sessionId} composer={recoveryComposer} sending={sending} /> : null}
    {queue.error ? <div role="alert">{queue.error}</div> : null}
    <input ref={input} type="file" hidden multiple onChange={event => { addFiles(Array.from(event.target.files ?? [])); event.target.value = '' }} />
    {phoneTray.photoInputs}
    {quotes.composer.preview}
    <AgentConversationComposer {...options.props} {...queue.props} {...(composerControls ? {} : lockedHarness(harness))}
      // Work holds the permissions only when it can change them; then the key below the draft gives way to it (phone-chat-dock.css).
      className={workOwnsPermissions ? 'gg-work-permissions' : undefined}
      renderPhoneHeader={composerControls ? modelControl => renderWorkComposerHeader(modelControl, composerControls, options, workOwnsPermissions, workView) : undefined}
      queuedPrompts={sessionComposerPrompts(queue.props.queuedPrompts, life.view, timeline.turns.at(-1))} mobile phoneActions={mobile} isWorking={agentWorking} canSubmit={canSubmitSessionComposer(sending, stopping, composerDraft.text, attachments, annotationItems.length)}
      onStop={agentWorking && approval?.stoppable !== false ? onStop : undefined} editorApiRef={receiveEditor} queryCommands={slash.query} onCommand={slash.onCommand}
      permissionRequest={approval?.request} permissionQueueCount={approval?.queueCount} onResolvePermission={approval?.resolve} agentName={agentName}
      takeover={approval?.run ? <PasswordRequestDock key={approval.run.requestId} request={approval.run} onRefuse={() => approval.resolve(PASSWORD_ASK_REJECT)} /> : undefined}
      editorOptions={{ clearOnSubmit: false, enterBehavior: 'newline', onCommandMenuOpenChange: slash.onOpenChange, inputRef: phoneTray.inputRef }}
      queuedPromptEdit={quotes.composer.queuedPromptEdit} onChangeQueuedPromptEdit={quotes.composer.changeQueuedPromptEdit} onFinishQueuedPromptEdit={quotes.composer.finishQueuedPromptEdit} renderQueuedPromptText={quotes.composer.renderQueuedPromptText}
      onInputChange={composerDraft.setText} onSubmit={submit} onSubmitWhileWorking={submit}
      attachmentExtra={sessionComposerAnnotationTray(sessionId, annotationItems.length,
        { submit, editor, composerDraft, sending, stopping, quotes, inFlight, uploads, setAttachments })}
      attachments={attachments.filter(item => !isAnnotationImage(item.id) || item.state === 'error')} onAttachmentsChange={changeAttachments} onViewAttachment={draftPreview.open}
      onRetryAttachment={uploads.retry} onFilesDropped={addFiles} longPasteAsFile={opensFiles !== 'none'} onImageFilesDropped={addFiles}
      phoneChatActions={mobile ? header => phoneTray.actions(header) : undefined}
      voiceButton={mobile ? undefined : ComposerToolbarButton}
      toolbarExtra={mobile ? undefined : <ComposerAttachButton disabled={sending} onPickFile={() => input.current?.click()} />} />
    {phoneTray.panel}
  </>
}

function hasNativeOfflineDraft(mobile: boolean, nativeRecord: boolean, local: boolean, phoneHost: boolean) {
  return !mobile && nativeRecord && !local && !phoneHost
}

/** The host's rows waiting in the queue above the composer (drawn there). */
function waitingIds(view: LifeView | null, tail: AgentWatchTimeline['turns'][number] | undefined): ReadonlySet<string> {
  return new Set(view?.pending.items.filter(item => waitingInQueue(view, item, tail)).map(item => item.messageId))
}

/** The host's rows without the ones waiting in the queue above the composer (drawn there). */
function withoutWaiting(view: LifeView | null, tail: AgentWatchTimeline['turns'][number] | undefined): LifeView | null {
  if (!view || !view.pending.items.some(item => waitingInQueue(view, item, tail))) return view
  const items = view.pending.items.filter(item => !waitingInQueue(view, item, tail))
  return { ...view, pending: { ...view.pending, count: items.length, items } }
}

/** 模型左边那颗锁着的 harness 标(桌面会话页同一颗);不知道 harness 时照旧不画。 */
function lockedHarness(harness: string | undefined) {
  if (!harness) return {}
  return { hideLockedAgent: false, selectedAgent: harness, agentOptions: [{ id: harness, name: engineLabel(harness), icon: <EngineIcon engine={harness} size={14} /> }] }
}
