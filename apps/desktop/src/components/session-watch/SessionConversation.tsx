import { useObserver } from 'mobx-react-lite'
import { hostNow } from '@/lib/devices/hostClocks'
import { AnnotationTray } from '@renderer/features/sessions/annotations/annotation-tray'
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
import { machineRpc } from './sessionpage-rpc'
import { sessionTimelineClient, readConversationFile } from '@/components/session-watch/sessionTimelineClient'
import type { ChatCommands, ChatView } from '@gugu/session-chat-ui'
import type { ComposerAttachment, PromptEditorRef } from '@gugu/session-ui/react/components'
import { MessageProvider } from '@gugu/session-ui/react/components'
import { SessionUiTheme } from '@/components/sessionpage/SessionUiTheme'
import { appendToDraft } from '@/store/chatContext'
import { useLocale } from '@/i18n'
import type { ExistingSessionModel } from './CreateTarget'
import { creationSkillInput } from './create-skill-draft'
import { useTheme } from '@/store/theme'
import { useSessionConversationDraft } from './use-session-conversation-draft'
import { useMobileShell } from '@/hooks/useMobileShell'
import { usePhoneInputQueue } from './use-phone-input-queue'
import { phoneQueueReady, phoneWaitingReceipts } from './phone-input-queue'
import { SessionTranscriptView } from '@/components/assistant-ui/session-transcript-view.aui'
import { AgentConversationComposer } from '@renderer/lib/chat/agent-conversation-view'
import { useDraftAttachmentPreview } from '../chat/useDraftAttachmentPreview'
import { useComposerFileUploads } from '@renderer/features/sessions/acp/use-composer-file-uploads'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import type { SettlementResponse, SessionpageSessionRespondResult, SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { withFileLinkLines } from '@gugu/core/shared/ui/fileLinkLines'
import { chatService } from '@/lib/chat'
import { getRendererSession } from '@/lib/sessionPublication'
import { agentFolderChat } from '@/lib/sessionConversation'
import type { AgentWatchTimeline } from './agent-watch-store'
import type { PendingSend } from './pending-sends'
import { stopBackgroundTask } from './sessionpage-rpc'
import { ConversationSettlements } from '@/components/chat/ConversationSettlements'
import { useConversationOptions } from '@/components/chat/useConversationOptions'
import { useOpenedOutputOpener } from './opened-output-opener'
import { sessionWorkingCopyReader } from '@/components/appSlot/phone-working-copy-file'
import { dismissSubagent } from '@renderer/features/sessions/view/subagent-dismissals'
import { usePhoneBackgroundTasks } from './background-tasks'
import { followConversationLink } from '@/lib/followConversationLink'
import { openMessageSender } from '@/lib/openMessageSender'
import { classifyFileLink } from '@gugu/core/shared/ui/guguLink'
import { ComposerAttachButton } from '@/components/chat/ComposerAttachButton'
import { messageForUser } from '@/lib/userFacingError'
import { messageFailureNotice, type MessageFailureAttempt } from '@/lib/messageFailureNotice'
import { runNativeInputAction } from '@/lib/nativeInputFailureNotice'
import { resendNativeInputByPerson } from '@/lib/nativeInputResend'
import { nativeUserAttachmentCommands } from './native-user-attachments'
import { usePhoneSessionQuotes } from './use-phone-session-quotes'
import { EngineIcon } from '@/components/AgentHarnessIdentity'
import { engineLabel } from '@/lib/usage/engineLabel'
import { useQueuedSessionInputs, useSessionInputAccount } from '@/lib/outbox/kinds/sessionInput'
import { localQueuedInputs } from './local-queued-inputs'
import type { SessionInput } from '@/lib/sessionInput'
import { projectRejectedSessionInputs } from '@/lib/pendingSessionInput'
import { phoneRecordWait, projectPhonePendingInputs, type PhoneRecordWait } from './phone-pending-inputs'
import { projectSessionPendingDeliveries, settledHostRow } from '@/lib/pendingSessionDeliveries'
import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'
import { useSessionLifeView } from './useSessionLifeView'
import { usePendingDeliveryHistory } from './usePendingDeliveryHistory'
import type { LifeView } from '@/session/shared/core/sessions/session-life'
import type { PendingPrompt } from '@gugu/session-chat-ui'
import { pendingPromptLanded } from '@session-chat/state/pending-prompt'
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
  pendingSends: readonly PendingSend[]; sending: boolean; agentWorking: boolean
  headerRunning?: boolean
  /** A failed timeline read leaves history visible with no confirmed live turn. */
  timelineUnavailable?: boolean
  onStop: () => void; stopping: boolean; footerNotice?: ReactNode; composerControls?: (modelControl: ReactNode, model: ExistingSessionModel, skills: ReturnType<typeof creationSkillInput>) => ReactNode; onLoadOlder: () => Promise<void>; onHeldShown?: (itemId: string) => void
  /** Only the existing Work controls may take ownership of the phone permission selector. */
  permissionsInWork?: boolean
  onAtBottom?: () => void; emptyNote?: ReactNode
  /** A live foreground snapshot, not a cached/offline history window. */
  queueReady?: boolean
}

type SessionLocation = Pick<SessionConversationProps, 'deviceId' | 'sessionId'> & { local: boolean; phoneHost: boolean }
type SessionSendTarget = Pick<SessionConversationProps, 'deviceId' | 'sessionId' | 'onSend' | 'onBeforeSend'>
type SessionSubmission = { attachments: ReadonlySet<string>; waiting: boolean; cancelWait(): void }
type SubmissionFailure = { revision: object; attachmentIds: string; notice: ReturnType<typeof messageFailureNotice> }
type InFlightSubmission = RefObject<SessionSubmission | null>
type EditorRef = RefObject<PromptEditorRef | null>
type ConversationDraft = ReturnType<typeof useSessionConversationDraft>
type ConversationOptions = ReturnType<typeof useConversationOptions>
type AttachmentState = ReturnType<typeof useSessionAttachmentState>
type SessionUploads = ReturnType<typeof useComposerFileUploads>
type SessionQuotes = ReturnType<typeof usePhoneSessionQuotes>
type SessionOutputs = ReturnType<typeof useSessionConversationOutputs>
type ComposerQueue = ReturnType<typeof usePhoneInputQueue>
type ReceivedInputs = ReturnType<typeof useSessionReceivedInputs>

/** The phone supplies session data and RPC actions to the same project conversation UI. */
export function SessionConversation({ timeline, deviceId, sessionId, projectId, agentName, agentUserId, harness, draft, onDraftApplied, startupPrompt, phoneHost = false, local = false, nativeRecord = false, hostReachable = true,
  machineLabel, sessionRuntime, respondingItemId, onRespond, onSend, pendingSends, sending, agentWorking,
  onStop, stopping, footerNotice, composerControls, permissionsInWork = false, onLoadOlder, onHeldShown, onAtBottom, emptyNote, onBeforeSend,
  queueReady = false, unseen = false, timelineUnavailable = false,
}: SessionConversationProps) {
  const { resolvedLocale } = useLocale()
  const { theme } = useTheme()
  const visibility = useConversationVisibility(true)
  const localClient = local ? sessionTimelineClient(true) : null
  const reading = useNativeConversationRead(deviceId, phoneHost ? undefined : sessionId, visibility.shown, () => timeline.turns)
  useMarkSeenWhenShown(useMemo(() => ({
    seen: !unseen,
    markSeen: () => {
      markNeedsYouSessionSeen({ deviceId, local, phoneHost, session: { conversationId: sessionId } }).catch((error: unknown) => {
        rendererLogger('session/read').warn({ sessionId, error: String(error) }, 'The shown task could not be marked read')
      })
    },
  }), [unseen, deviceId, local, phoneHost, sessionId]), visibility.shown)
  const view = useRef<ChatView | null>(null)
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
  const { attachments, setAttachments, attachmentWaiting } = attachmentState
  useApplySessionDraft(editor, draft, onDraftApplied, draftText, setDraftText)
  const options = useConversationOptions(sessionRuntime === 'pty' ? null : { deviceId, sessionId, local, phoneHost, reachable: hostReachable }, harness ? engineLabel(harness) : agentName, mobile)
  const workOwnsPermissions = composerWorkControlsPermissions(mobile, permissionsInWork, composerControls, options)
  const { senderInputs, skillDraft, life, localQueueKey, localInputs, queue } = useSessionComposerQueue(timeline, editor,
    { deviceId, sessionId, local, phoneHost, hostReachable, pendingSends, mobile, agentWorking, stopping, queueReady, steers: options.steers })
  const quotes = usePhoneSessionQuotes({ deviceId, sessionId, timeline, draftText, setDraftText, queue: queue.props, onLoadOlder, editor, view })
  const receiveEditor = useReceiveSessionEditor(editor, draftText, quotes.composer.queuedPromptEdit)
  const { uploads, draftPreview } = useSessionAttachmentUploads({ agentUserId, deviceId, sessionId,
    localQueueKey, shown: visibility.shown, mobile }, editor, inFlight, setAttachments)
  const { addFiles, changeAttachments } = sessionAttachmentActions(attachmentState, uploads, inFlight, mobile)
  useConversationComposerHandoff(sessionId, visibility.shown, editor, { addFiles, setDraftText, draftText })
  const submit = sessionSubmit({ deviceId, sessionId, onSend, onBeforeSend, sending, stopping },
    { inFlight, submissionFailures, sendTarget, composerDraft, attachmentState, uploads, annotationDraft, quotes, resolvedLocale, view })
  const recoveryComposer = useSessionDraftRecovery(composerDraft, attachments)
  const outputs = useSessionConversationOutputs(deviceId, sessionId, local, setDraftText)
  const { openFile, handlers: outputHandlers } = outputs
  const background = usePhoneBackgroundTasks(deviceId, sessionId, timeline.turns, dismissals, !phoneHost, timeline.subagents, local, timeline.runtime)
  const { waitingInputs, placeableLife, projectedInputs, pendingPrompt } = useSessionPendingPrompts(
    timeline, sessionId, senderInputs, life.view, startupPrompt)
  const { received, lifeView, receiptHistory, turns, pendingMessages } = useSessionReceivedInputs(
    timeline, { deviceId, sessionId, local, phoneHost, nativeRecord }, { life, placeableLife, pendingSends, projectedInputs, senderInputs })
  const commands = useSessionTranscriptCommands(
    { deviceId, sessionId, projectId, local, phoneHost, nativeRecord, agentUserId, agentName, onStop, onHeldShown },
    { received, lifeView, openFile, outputHandlers, quotes, localClient, setDismissals, setBackgroundError },
  )
  const composer = renderSessionComposer(
    { sessionId, deviceId, timeline, sessionRuntime, machineLabel, respondingItemId, onRespond, footerNotice,
      phoneHost, sending, stopping, harness, composerControls, agentWorking, onStop },
    { mobile, life, receiptHistory, backgroundError, recoveryComposer, queue, input, addFiles, quotes, options,
      workOwnsPermissions, skillDraft, localInputs, waitingInputs, composerDraft, attachments, annotationItems,
      receiveEditor, submit, attachmentWaiting, editor, inFlight, uploads, setAttachments, changeAttachments, draftPreview },
  )
  return <SessionUiTheme theme={theme}><MessageProvider locale={resolvedLocale} translate={translateSessionMessage}>
    <div ref={visibility.ref} className="relative flex min-h-0 flex-1 flex-col"><SessionTranscriptView uri={sessionId} turns={turns} activeTurnId={timelineUnavailable ? null : timeline.runtime?.activeTurnId} pendingPrompt={pendingPrompt ?? startupPrompt ?? pendingSends[0] ?? null} pendingMessages={pendingMessages} mobile commands={commands} backgroundTasks={background}
      onReachStart={quotes.loadOlder} composerContent={composer} shown={visibility.shown} onAtBottomChange={atBottom => { reading.onAtBottomChange(atBottom); if (atBottom) onAtBottom?.() }} onVisibleItems={reading.onVisibleItems} contentOverlay onReady={ready => { view.current = ready; setOverlay(ready.contentOverlay ?? null); reading.onReady(ready) }} className="relative min-h-0 flex-1" />
    {overlay ? createPortal(turns.length === 0 ? emptyNote : null, overlay) : null}</div>{outputs.panel}{options.confirmation}{draftPreview.panel}
  </MessageProvider></SessionUiTheme>
}

function useSessionAttachmentState(deviceId: string, sessionId: string) {
  const [attachments, setAttachmentState] = useState<ComposerAttachment[]>([])
  const attachmentsRef = useRef(attachments)
  const setAttachments = useCallback((update: ComposerAttachment[] | ((current: ComposerAttachment[]) => ComposerAttachment[])) => {
    const next = typeof update === 'function' ? update(attachmentsRef.current) : update
    attachmentsRef.current = next; setAttachmentState(next)
  }, [])
  const fileSelection = useAttachmentFileSelection(attachments, `${deviceId}/${sessionId}`)
  const [attachmentWaiting, setAttachmentWaiting] = useState(false)
  return { attachments, attachmentsRef, setAttachments, fileSelection, attachmentWaiting, setAttachmentWaiting }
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

function useSessionComposerQueue(timeline: AgentWatchTimeline, editor: EditorRef,
  { deviceId, sessionId, local, phoneHost, hostReachable, pendingSends, mobile, agentWorking, stopping, queueReady, steers }:
    SessionLocation & Required<Pick<SessionConversationProps, 'hostReachable' | 'pendingSends' | 'agentWorking' | 'stopping' | 'queueReady'>>
    & { mobile: boolean; steers: ConversationOptions['steers'] },
) {
  const senderInputs = useQueuedSessionInputs(sessionId)
  const account = useSessionInputAccount()
  const skillDraft = creationSkillInput(skill => editor.current?.insertMention(skill))
  const life = useSessionLifeView(deviceId, sessionId, local, !phoneHost && hostReachable,
    timeline.queuedPrompts.length > 0 || pendingSends.length > 0 || senderInputs.length > 0)
  const localQueue = useRef<{ key: string; inputs: readonly SessionInput[] }>({ key: '', inputs: [] })
  const localQueueKey = `${account}/${deviceId}/${sessionId}`
  const localInputs = mobile && account ? localQueuedInputs(localQueue.current.key === localQueueKey ? localQueue.current.inputs : [],
    senderInputs, timeline.queuedPrompts, timeline.turns) : []
  localQueue.current = { key: localQueueKey, inputs: localInputs }
  const queue = usePhoneInputQueue({ deviceId, sessionId, local, phoneHost }, senderInputs, timeline.queuedPrompts,
    timeline.turns, agentWorking, stopping, phoneQueueReady(queueReady, phoneHost, life.view), steers,
    () => phoneQueueReady(queueReady, phoneHost, life.current()))
  return { senderInputs, skillDraft, life, localQueueKey, localInputs, queue }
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
  { agentUserId, deviceId, sessionId, localQueueKey, shown, mobile }: Pick<SessionConversationProps, 'agentUserId' | 'deviceId' | 'sessionId'>
    & { localQueueKey: string; shown: boolean; mobile: boolean },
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
  const draftPreview = useDraftAttachmentPreview(localQueueKey, shown, uploads.draftFile, (id, file, caption, original) => {
    if (inFlight.current) throw new Error(translateSessionMessage('composer.attachmentWaiting'))
    uploads.replaceImage(id, original, file, mobile)
    if (caption) editor.current?.insertText(caption, 'end')
  })
  return { uploads, draftPreview }
}

function sessionAttachmentActions({ attachmentsRef, fileSelection, setAttachmentWaiting, setAttachments }: AttachmentState,
  uploads: SessionUploads, inFlight: InFlightSubmission, mobile: boolean,
) {
  const addFiles = (files: File[]) => {
    for (const { id, file } of fileSelection.choose(files)) {
      void uploads.add({ id, name: file.name, kind: file.type.startsWith('image/') ? 'image' : 'file', mimeType: file.type, hasLocalPreview: mobile }, file)
    }
  }
  const changeAttachments = (visible: ComposerAttachment[]) => {
    const next = [...visible, ...attachmentsRef.current.filter(item => isAnnotationImage(item.id) && item.state !== 'error' && !visible.some(kept => kept.id === item.id))]
    const kept = new Set(next.map(file => file.id))
    const submission = inFlight.current
    if (submission?.waiting && [...submission.attachments].some(id => !kept.has(id))) {
      submission.cancelWait()
      inFlight.current = null
      setAttachmentWaiting(false)
    }
    uploads.keepOnly(kept)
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

function sessionSubmit(target: SessionSendTarget & Pick<SessionConversationProps, 'sending' | 'stopping'>,
  { inFlight, submissionFailures, sendTarget, composerDraft, attachmentState, uploads, annotationDraft, quotes, resolvedLocale, view }: {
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
  },
) {
  const { deviceId, sessionId, sending, stopping } = target
  const { attachments, attachmentsRef, setAttachments, setAttachmentWaiting } = attachmentState
  const currentSendTarget = () => conversationSendTarget(sendTarget.current, target)
  const checkBeforeSend = (attempt: MessageFailureAttempt) => checkSessionSend(currentSendTarget, attempt)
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
    const quote = quotes.quote.take()
    let cancelWait!: () => void
    const cancelled = new Promise<false>(resolve => { cancelWait = () => resolve(false) })
    const submission = { attachments: new Set(attachmentsRef.current.map(file => file.id)), waiting: uploads.unsettled(), cancelWait }
    inFlight.current = submission
    try {
      setAttachmentWaiting(submission.waiting)
      if (!await Promise.race([uploads.waitForUploads(), cancelled]) || inFlight.current !== submission) return
      submission.waiting = false
      setAttachmentWaiting(false)
      const sentAttachments = attachmentsRef.current.filter(file => submission.attachments.has(file.id))
      const files = uploads.files(sentAttachments.map(file => file.id))
      const { text, annotations } = annotatedSend(value, annotated, resolvedLocale)
      if (!(text || files.length || annotations) || !checkBeforeSend(attempt)) return
      try {
        // A later reader gesture supersedes this local send, including while its commit waits.
        view.current?.setScrollMode({ kind: 'tail' })
        // The files are in the agent's DM folder: the words carry their links (`fileLinkLines`).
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
      if (inFlight.current === submission) { setAttachmentWaiting(false); inFlight.current = null }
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

function checkSessionSend(currentSendTarget: () => Pick<SessionSendTarget, 'onSend' | 'onBeforeSend'>, attempt: MessageFailureAttempt) {
  try { currentSendTarget().onBeforeSend?.(); return true }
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
  lifeView: LifeView | null, startupPrompt: SessionConversationProps['startupPrompt'],
) {
  const nativeTurns = timeline.turns
  const pendingInput = useRef<{ sessionId: string; prompts: readonly PendingPrompt[] }>({ sessionId, prompts: [] })
  // Kept across renders like `pendingInput`: an input judged placeable is never held later (see `phoneRecordWait`).
  // A held input is withheld from every projection, so each first places it against the record that has its turn.
  const recordWait = useRef<PhoneRecordWait | null>(null)
  recordWait.current = phoneRecordWait(recordWait.current, sessionId, senderInputs, nativeTurns)
  const waitingInputs = recordWait.current.waiting
  const placeableSender = useMemo(() => waitingInputs.size ? senderInputs.filter(input => !waitingInputs.has(input.id)) : senderInputs, [senderInputs, waitingInputs])
  const placeableLife = useMemo(() => withoutWaiting(lifeView, waitingInputs), [lifeView, waitingInputs])
  const hostInputs = useMemo(() => sessionHostInputs(placeableLife?.pending.items, timeline.queuedPrompts),
    [placeableLife?.pending.items, timeline.queuedPrompts])
  const projectedInputs = useMemo(() => projectPhonePendingInputs(pendingInput.current.sessionId === sessionId ? pendingInput.current.prompts : [],
    placeableSender, hostInputs.filter(input => !waitingInputs.has(input.messageId)), nativeTurns), [sessionId, placeableSender, hostInputs, nativeTurns, waitingInputs])
  const projectedInput = projectedInputs[0]
  const pendingPrompt = projectedInput && startupPrompt?.id === projectedInput.id
    ? { ...projectedInput, starting: startupPrompt.starting } : projectedInput
  pendingInput.current = { sessionId, prompts: projectedInputs }
  return { waitingInputs, placeableLife, projectedInputs, pendingPrompt }
}

function sessionHostInputs(pending: LifeView['pending']['items'] | undefined, queued: AgentWatchTimeline['queuedPrompts']) {
  const inputs = [...(pending ?? [])]
  for (const receipt of phoneWaitingReceipts(queued)) if (!inputs.some(input => input.messageId === receipt.messageId)) inputs.push(receipt)
  return inputs
}

function useSessionReceivedInputs(timeline: AgentWatchTimeline,
  { deviceId, sessionId, local, phoneHost, nativeRecord }: SessionLocation & { nativeRecord: boolean },
  { life, placeableLife, pendingSends, projectedInputs, senderInputs }: {
    life: ReturnType<typeof useSessionLifeView>
    placeableLife: LifeView | null
    pendingSends: readonly PendingSend[]
    projectedInputs: ReturnType<typeof useSessionPendingPrompts>['projectedInputs']
    senderInputs: readonly SessionInput[]
  },
) {
  const nativeTurns = timeline.turns
  const received = useRef<{ key: string; inputs: readonly PendingPrompt[] }>({ key: '', inputs: [] })
  // Commands read the host view at click time; a new view must not republish them (see `commands`).
  const lifeView = useRef(life.view)
  lifeView.current = life.view
  const receivedKey = `${deviceId}/${sessionId}`
  // Phone-host jobs expose their waiting envelope through the existing native queue snapshot.
  const phonePending = useMemo(() => phoneHost ? phonePendingView(sessionId, timeline.queuedPrompts) : null,
    [phoneHost, sessionId, timeline.queuedPrompts])
  const receivedInputs = useMemo(() => projectSessionPendingDeliveries(received.current.key === receivedKey ? received.current.inputs : [], phonePending ?? placeableLife, nativeTurns, undefined, timeline.hasOlder),
    [receivedKey, phonePending, placeableLife, nativeTurns, timeline.hasOlder])
  const receiptHistory = usePendingDeliveryHistory({ deviceId, sessionId, local, enabled: nativeRecord && !phoneHost,
    ready: timeline.cursor !== null, hasOlder: timeline.hasOlder, turns: nativeTurns, inputs: receivedInputs })
  const turns = receiptHistory.turns
  const settledInputs = useMemo(() => receivedInputs.filter(input => input.delivery?.state !== 'accepted' || !pendingPromptLanded(input, turns)), [receivedInputs, turns])
  received.current = { key: receivedKey, inputs: settledInputs }
  const pendingMessages = useMemo(() => [...settledInputs.filter(receiptHistory.visible), ...projectedInputs.slice(1), ...projectRejectedSessionInputs(senderInputs, nativeTurns), ...pendingSends.slice(1).map(send => ({
    ...send, held: true, baselineMessageIds: [...send.baseline], delivery: { state: 'sending' as const },
  }))], [settledInputs, projectedInputs, receiptHistory.visible, pendingSends, senderInputs, nativeTurns])
  return { received, lifeView, receiptHistory, turns, pendingMessages }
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
  { received, lifeView, openFile, outputHandlers, quotes, localClient, setDismissals, setBackgroundError }: {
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
  const phoneRetryCommands = usePhoneInterruptedRetry(phoneHost, deviceId, sessionId)
  const userAttachments = useSessionUserAttachments(deviceId, local, openFile)
  // Publishing new commands remeasures every Solid transcript row. Editing a
  // phone draft must not rebuild the history before its outbox commit can run.
  const commands = useMemo<ChatCommands>(() => ({
    ...rejectedInputCommands,
    ...phoneRetryCommands,
    onRetrySend: id => retrySessionConversationInput(id, { deviceId, sessionId, local },
      received.current.inputs, lifeView.current, rejectedInputCommands),
    canDiscardSend: id => !!rejectedInputCommands.canDiscardSend?.(id) || settledHostRow(lifeView.current, id),
    onDiscardSend: id => {
      if (rejectedInputCommands.canDiscardSend?.(id)) return rejectedInputCommands.onDiscardSend?.(id)
      void runNativeInputAction(sessionId, id, local ? null : deviceId, () => machineRpc(deviceId, local).sessions.lifeDiscard(sessionId, id))
    },
    ...(nativeRecord && !phoneHost ? userAttachments : { onViewAttachment: userAttachments.onViewAttachment }),
    classifyLink: classifyFileLink,
    // On the desktop a link here is asked on this session's page (`followConversationLink`): a folder file opens beside it.
    onOpenLink: href => followConversationLink(href, phoneHost || !projectId ? null : { kind: 'session', projectId, sessionId }), onOpenSender: openMessageSender,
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
  }), [rejectedInputCommands, phoneRetryCommands, nativeRecord, phoneHost, userAttachments, openFile, outputHandlers, sessionId, projectId, agentUserId, quotes.commands, deviceId, local, localClient, agentName, onStop, onHeldShown, received, lifeView, setDismissals, setBackgroundError])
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
  options: ConversationOptions, workOwnsPermissions: boolean, skillDraft: ReturnType<typeof creationSkillInput>,
) {
  return composerControls(modelControl, {
        options: options.props.modelOptions, selected: options.props.selectedModel, onPick: options.props.onModelChange, onOpen: options.props.onModelMenuOpen,
        effortOptions: options.props.effortOptions, selectedEffort: options.props.selectedEffort, defaultEffort: options.props.defaultEffort,
        onEffortChange: options.props.onEffortChange, fastMode: options.props.fastMode, onFastModeChange: options.props.onFastModeChange,
        fastModePending: options.fastModePending,
        ...(workOwnsPermissions ? { permissionModeOptions: options.props.permissionModeOptions,
          selectedPermissionMode: options.props.selectedPermissionMode, onPermissionModeChange: options.props.onPermissionModeChange } : {}),
      }, skillDraft)
}

function sessionComposerPrompts(queued: ComposerQueue['props']['queuedPrompts'], localInputs: readonly SessionInput[],
  waitingInputs: ReturnType<typeof useSessionPendingPrompts>['waitingInputs'],
) {
  return [...queued, ...localInputs.filter(input => !input.failure).map(input => ({ id: input.id, text: input.text, origin: 'manual' as const, locked: true })),
    ...[...waitingInputs].filter(([id]) => !queued.some(prompt => prompt.id === id) && !localInputs.some(input => input.id === id)).map(([id, input]) => ({ id, text: input.text, origin: 'manual' as const, locked: true }))]
}

function canSubmitSessionComposer(sending: boolean, stopping: boolean, text: string, attachmentCount: number, annotationCount: number) {
  return !sending && !stopping && (!!text.trim() || attachmentCount > 0 || annotationCount > 0)
}

function sessionComposerAnnotationTray(sessionId: string, count: number,
  { submit, editor, composerDraft, sending, stopping, attachmentWaiting, quotes, inFlight, uploads, setAttachments }: {
    submit: ReturnType<typeof sessionSubmit>
    editor: EditorRef
    composerDraft: ConversationDraft
    sending: boolean
    stopping: boolean
    attachmentWaiting: boolean
    quotes: SessionQuotes
    inFlight: InFlightSubmission
    uploads: SessionUploads
    setAttachments: AttachmentState['setAttachments']
  },
) {
  return count ? <AnnotationTray conversation={{ kind: 'session', sessionId }} onSend={() => { void submit(editor.current?.getText() ?? composerDraft.text) }} enabled={!sending && !stopping && !attachmentWaiting && !quotes.composer.queuedPromptEdit}
    onRemove={id => { if (!inFlight.current) { const imageId = annotationImageId(id); uploads.forget(imageId); setAttachments(current => current.filter(file => file.id !== imageId)) } }} /> : null
}

function renderSessionComposer(
  { sessionId, deviceId, timeline, sessionRuntime, machineLabel, respondingItemId, onRespond, footerNotice,
    phoneHost, sending, stopping, harness, composerControls, agentWorking, onStop }: Pick<SessionConversationProps,
    'sessionId' | 'deviceId' | 'timeline' | 'sessionRuntime' | 'machineLabel' | 'respondingItemId' | 'onRespond' | 'footerNotice'
    | 'sending' | 'stopping' | 'harness' | 'composerControls' | 'agentWorking' | 'onStop'> & { phoneHost: boolean },
  { mobile, life, receiptHistory, backgroundError, recoveryComposer, queue, input, addFiles, quotes, options,
    workOwnsPermissions, skillDraft, localInputs, waitingInputs, composerDraft, attachments, annotationItems,
    receiveEditor, submit, attachmentWaiting, editor, inFlight, uploads, setAttachments, changeAttachments, draftPreview }: {
    mobile: boolean
    life: ReturnType<typeof useSessionLifeView>
    receiptHistory: ReturnType<typeof usePendingDeliveryHistory>
    backgroundError: string | null
    recoveryComposer: ReturnType<typeof useSessionDraftRecovery>
    queue: ComposerQueue
    input: RefObject<HTMLInputElement | null>
    addFiles: ReturnType<typeof sessionAttachmentActions>['addFiles']
    quotes: SessionQuotes
    options: ConversationOptions
    workOwnsPermissions: boolean
    skillDraft: ReturnType<typeof creationSkillInput>
    localInputs: readonly SessionInput[]
    waitingInputs: ReturnType<typeof useSessionPendingPrompts>['waitingInputs']
    composerDraft: ConversationDraft
    attachments: ComposerAttachment[]
    annotationItems: Parameters<typeof annotatedSend>[1]
    receiveEditor: ReturnType<typeof useReceiveSessionEditor>
    submit: ReturnType<typeof sessionSubmit>
    attachmentWaiting: boolean
    editor: EditorRef
    inFlight: InFlightSubmission
    uploads: SessionUploads
    setAttachments: AttachmentState['setAttachments']
    changeAttachments: ReturnType<typeof sessionAttachmentActions>['changeAttachments']
    draftPreview: ReturnType<typeof useDraftAttachmentPreview>
  },
) {
  return <>
    <ConversationSettlements sessionId={sessionId} settlements={timeline.settlements} runtime={sessionRuntime} mobile machine={machineLabel} busyItemId={respondingItemId} respond={onRespond} />
    {footerNotice}
    {backgroundError ? <div role="alert">{backgroundError}</div> : null}
    {life.error || receiptHistory.error ? <div role="alert">{life.error ?? receiptHistory.error}</div> : null}
    {phoneHost ? <PhoneSessionDraftRecovery deviceId={deviceId} sessionId={sessionId} composer={recoveryComposer} sending={sending} /> : null}
    {queue.error ? <div role="alert">{queue.error}</div> : null}
    <input ref={input} type="file" hidden multiple onChange={event => { addFiles(Array.from(event.target.files ?? [])); event.target.value = '' }} />
    {quotes.composer.preview}
    <AgentConversationComposer {...options.props} {...queue.props} {...(composerControls ? {} : lockedHarness(harness))}
      permissionModeOptions={workOwnsPermissions ? null : options.props.permissionModeOptions}
      renderPhoneHeader={composerControls ? modelControl => renderWorkComposerHeader(modelControl, composerControls, options, workOwnsPermissions, skillDraft) : undefined}
      queuedPrompts={sessionComposerPrompts(queue.props.queuedPrompts, localInputs, waitingInputs)} mobile phoneActions={mobile} isWorking={agentWorking} canSubmit={canSubmitSessionComposer(sending, stopping, composerDraft.text, attachments.length, annotationItems.length)}
      onStop={agentWorking ? onStop : undefined} editorApiRef={receiveEditor} editorOptions={{ clearOnSubmit: false, enterBehavior: 'newline' }}
      queuedPromptEdit={quotes.composer.queuedPromptEdit} onChangeQueuedPromptEdit={quotes.composer.changeQueuedPromptEdit} onFinishQueuedPromptEdit={quotes.composer.finishQueuedPromptEdit} renderQueuedPromptText={quotes.composer.renderQueuedPromptText}
      onInputChange={composerDraft.setText} onSubmit={submit} onSubmitWhileWorking={submit}
      attachmentStatus={attachmentWaiting ? translateSessionMessage('composer.attachmentWaiting') : undefined}
      attachmentExtra={sessionComposerAnnotationTray(sessionId, annotationItems.length,
        { submit, editor, composerDraft, sending, stopping, attachmentWaiting, quotes, inFlight, uploads, setAttachments })}
      attachments={attachments.filter(item => !isAnnotationImage(item.id) || item.state === 'error')} onAttachmentsChange={changeAttachments} onViewAttachment={draftPreview.open}
      onRetryAttachment={uploads.retry} onFilesDropped={addFiles} onImageFilesDropped={addFiles}
      onAttach={mobile ? () => input.current?.click() : undefined}
      toolbarExtra={mobile ? undefined : <ComposerAttachButton disabled={sending} mobile={false} onPickFile={() => input.current?.click()} />} />
  </>
}

function hasNativeOfflineDraft(mobile: boolean, nativeRecord: boolean, local: boolean, phoneHost: boolean) {
  return !mobile && nativeRecord && !local && !phoneHost
}

/** The host's queue without this phone's inputs that wait for the page's record (`phoneRecordWait`). */
function withoutWaiting(view: LifeView | null, waiting: ReadonlyMap<string, unknown>): LifeView | null {
  if (!view || !waiting.size || !view.pending.items.some(item => waiting.has(item.messageId))) return view
  const items = view.pending.items.filter(item => !waiting.has(item.messageId))
  return { ...view, pending: { ...view.pending, count: items.length, items } }
}

/** 模型左边那颗锁着的 harness 标(桌面会话页同一颗);不知道 harness 时照旧不画。 */
function lockedHarness(harness: string | undefined) {
  if (!harness) return {}
  return { hideLockedAgent: false, selectedAgent: harness, agentOptions: [{ id: harness, name: engineLabel(harness), icon: <EngineIcon engine={harness} size={14} /> }] }
}
