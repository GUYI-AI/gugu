import { wakeCreditPrompt } from '@/lib/billing/creditExhaustion'
import { creationMessageId } from '@shared/core/sessions/session-life'
import type { FirstPrompt } from '../../components/session-watch/use-timeline-session'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { VoiceChatComposer } from '@/components/chat/VoiceChatComposer'
import { rendererLogger } from '@/lib/log'
import { messageForUser, safeErrorDiagnostic } from '@/lib/userFacingError'
import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  type AppendMessage,
  type ThreadMessageLike,
} from '@assistant-ui/react'
import type { Device } from '@gugu/core/shared/types/chat'
import type {
  SessionpageSessionCreateModels,
  SessionpageSessionSummary,
  SessionpageSessionCreateRequest,
  SessionpageSessionCreateResult,
} from '@gugu/session-core/session-record/contract'
import type { PromptEditorRef } from '@gugu/session-ui/react/components'
import { Thread, ThreadComposer } from '@/components/assistant-ui/thread.aui'
import { ComposerExtrasProvider } from '@/components/assistant-ui/composer-extras'
import { Button } from '@/components/ui/Button'
import { RefreshFailed } from '@/components/ui/RefreshFailed'
import { isAgentHostDevice, isPhoneDevice } from '@gugu/core/cloud/devices'
import { useAuth } from '@/store/auth'
import { useDevicesStore } from '@/store/devicesContext'
import { forgetPhoneSessionCreate, readPhoneSessionCreate, rememberPhoneSessionCreate } from '../local-agent/phoneSessionCreate'
import { AgentWatchScreen } from '../../components/session-watch/AgentWatchChrome'
import { LiveGlyph } from '../../components/session-watch/StatusGlyph'
import { useMachineLabel } from '../../components/session-watch/useMachineLabel'
import { visibleMachines } from '../../components/session-watch/machine-list'
import { createMachines, type CreateMachine } from '../../components/session-watch/create-target'
import { CreateTarget, type CreationConfiguration } from '../../components/session-watch/CreateTarget'
import { PhoneHostSetupEntry } from '../../components/session-watch/PhoneHostSetupEntry'
import { ConnectionStatus } from '@/components/connection/ConnectionStatus'
import { connectionStateOf } from '@/components/connection/connectionState'
import { CloudWakeAction } from '../../components/session-watch/CloudWakeAction'
import { useCloudComputerWake } from '../../hooks/useWakeCloudComputer'
import { guguReasonInText, remoteFailureKind } from '@gugu/session-core/session-record/contract'
import { withFileLinkLines, type LinkedFolderFile } from '@gugu/core/shared/ui/fileLinkLines'
import { guguReasonText } from '@renderer/features/sessions/gugu-reason'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { SessionpageRpcError, createSession, createPhoneSession, ensureAgentChatOn, machineRpc } from '../../components/session-watch/sessionpage-rpc'
import { placeFolderFile, type FolderFileTarget } from '@/lib/attachmentsEndpoint'
import { composerDrafts } from '@renderer/features/sessions/composer-drafts'
import { openFolderProjectOnHost } from '@renderer/features/sessions/open-folder-project'
import { enqueueSessionInput, holdTurnFile } from '@/lib/outbox/kinds/sessionInput'
import { refreshFailure, useReplica } from '@/lib/replica'
import { sessionCreateModels, sessionCreateOptions } from '@/lib/agentModelReplicas'
import { bindCreationDraft, mobileCreationDraftKey } from './create-session-draft'
import { createAttachmentDraftAdapter } from './create-attachment-adapter'
import { creationThinking } from '../../components/session-watch/creation-thinking'
import { creationFailureDiagnostic } from './create-failure-diagnostic'
import { PhoneComposerSheet } from '../composer/PhoneComposerControls'
import { useNewTaskPlace } from '../chat/usePhoneGroupTaskFolder'
import { useSessionComposerExpressions } from '@/components/chat/useSessionComposerExpressions'
import { ComposerEmptyHero, starterKeys } from '@renderer/features/sessions/composer-empty-hero'
import '../../components/session-watch/session-flow-catalog'
import '../../components/session-watch/agent-watch.css'
import {
  createBlocker,
  createModelNeedsSignIn,
  initialSelection,
  lastUsedDropped,
  reconcileModel,
  submittedCreationSelection,
  toSessionSummary,
  type CreateSelection,
  type LastUsedItem,
} from '../../components/session-watch/create-session-form'

const createLog = rendererLogger('mobile/agent-watch')
const NO_STARTERS = [] as const
/** Before the machine's options are read nothing is picked (the options pill is not drawn until they are). */
const NO_SELECTION: CreateSelection = { harness: null, model: null, permissionMode: null, effort: null }

/** 「没沿用上」那句话里每一格叫什么 —— 与选项胶囊上的行名同一套词。 */
const LAST_USED_ITEM_LABEL_KEYS: Record<LastUsedItem, string> = {
  harness: 'agentWatch.create.harness',
  permissionMode: 'agentWatch.create.permissionLabel',
  model: 'agentWatch.create.model',
  effort: 'agentWatch.create.effort',
}

/**
 * A session made for a first turn with files whose turn is not sent yet (a file did not go into its DM): by draft, so
 * sending the same draft again sends the turn into that session instead of making another. `placed` holds each file
 * that went into the DM: that send places only the others, ❌ these again.
 */
const createdAwaitingFiles = new Map<string, {
  deviceId: string; request: SessionpageSessionCreateRequest; result: SessionpageSessionCreateResult
}>()

/** The machine a draft's session was made on while its first turn waits for its files; none, no such session. */
function awaitingDeviceId(draftKey: string | null): string | null {
  return (draftKey && createdAwaitingFiles.get(draftKey)?.deviceId) || null
}

/**
 * Puts a turn's files into a chat's folder, each at most once: `placed` is that chat's record, by file (❌ by
 * attachment id: an edited picture keeps its id and is a new file); a file it has is not placed again. Every placement
 * settles before a failure is said, so each that went in is recorded.
 */
async function placeFolderFiles(files: readonly File[], to: FolderFileTarget, placed: Map<File, LinkedFolderFile>): Promise<LinkedFolderFile[]> {
  const placing = await Promise.allSettled(files.map(async (file) => {
    if (!placed.has(file)) placed.set(file, await placeFolderFile(file, to))
  }))
  const failed = placing.find((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected')
  if (failed) throw failed.reason
  return files.map((file) => placed.get(file)!)
}

async function prepareDesktopFolder(deviceId: string, cwd: string) {
  try {
    const opened = await openFolderProjectOnHost(machineRpc(deviceId).projects, cwd)
    return { projectId: opened.projectId, cwd: opened.folder.path }
  } catch (error) {
    if (error instanceof SessionpageRpcError) throw error
    throw new SessionpageRpcError('project_open_failed', 'Could not open the selected folder')
  }
}

/**
 * A first turn with files sent once its session exists, as any later one: its files go with it (`holdTurnFile`), drawn
 * from here from the first frame and put in the agent's folder as it goes (`agentFolderChat`: the group it is born in,
 * known here from the request before any list names the session, else its DM). Until it is queued, the draft keeps the
 * made session (`createdAwaitingFiles`), so sending the draft again finishes this turn instead of making another session.
 */
async function sendFirstTurnAfterCreation({ draftKey, deviceId, phone, request, result, files, text }: {
  draftKey: string | null; deviceId: string; phone: boolean; request: SessionpageSessionCreateRequest
  result: SessionpageSessionCreateResult; files: readonly File[]; text: string
}): Promise<{ id: string }> {
  if (draftKey) createdAwaitingFiles.set(draftKey, { deviceId, request, result })
  const folderChatId = request.chatId ?? (phone ? result.chatId : await ensureAgentChatOn(deviceId, { projectId: result.projectId, sessionId: result.conversationId }))
  if (!folderChatId) throw new Error('The agent chat of this session is not available')
  const linked = await Promise.all(files.map(file => holdTurnFile(file, { folderChatId })))
  // The new session's first message, under the id the opened session draws it by.
  const sent = await enqueueSessionInput({ deviceId, sessionId: result.conversationId, text: withFileLinkLines(text, linked), queued: false,
    id: creationMessageId({ id: result.conversationId, initialMessageId: undefined }, 0) })
  if (draftKey) createdAwaitingFiles.delete(draftKey)
  return sent
}

type CreatedHandler = (session: SessionpageSessionSummary, firstPrompt: FirstPrompt | undefined, result?: SessionpageSessionCreateResult) => void

type AgentCardGroup = { chatId: string; name: string }
type CreateSessionPageProps = {
  onBack?: () => void
  onCreated: (device: Device, ...created: Parameters<CreatedHandler>) => void
}
type GroupSheet = { group: AgentCardGroup; onClose: () => void }

export function CreateSessionPage(props: CreateSessionPageProps) {
  return <CreateSessionForm {...props} />
}

export function CreateSessionSheet({ group, onClose, onCreated }: GroupSheet & Pick<CreateSessionPageProps, 'onCreated'>) {
  const { t: tFlow } = useTranslation('mobileTaskFlow')
  return <PhoneComposerSheet open onClose={onClose} title={translateSessionMessage('session.newTask')}
    testId="phone-group-agent-sheet" className="gg-phone-group-agent-sheet" shadeClassName="gg-phone-group-agent-shade">
    <div className="gg-phone-group-agent-destination" data-testid="phone-group-agent-destination">
      <span>{tFlow('sendToGroup')}</span><span>{group.name}</span>
    </div>
    <CreateSessionForm agentCardGroup={group} onCreated={onCreated} />
  </PhoneComposerSheet>
}

/** When the picked place is unavailable, keep a pending send on its original machine only. */
function editingMachineFor(place: Pick<ReturnType<typeof useNewTaskPlace>, 'machine' | 'onlineComputer'>, kept: CreateMachine | undefined, submittedDeviceId: string | null) {
  if (place.machine) return place.machine
  if (submittedDeviceId) return kept?.device.device_id === submittedDeviceId ? kept : undefined
  return place.onlineComputer ?? kept
}

function CreateSessionForm({ agentCardGroup = null, onBack, onCreated }: CreateSessionPageProps & { agentCardGroup?: AgentCardGroup | null }) {
  const { t: tFlow } = useTranslation('mobileTaskFlow')
  const ownerId = useAuth().user?.id ?? null
  const { devices: hosts, phones, loading, error } = useDevicesStore()
  const { isHome, label: machineLabel } = useMachineLabel()
  const devices = useMemo(() => [...new Map([...hosts, ...(phones ?? [])].map((one) => [one.device_id, one])).values()], [hosts, phones])
  const machines = useMemo(() => visibleMachines(devices, isHome), [devices, isHome])
  const rows = useMemo(() => createMachines(machines), [machines])
  const draftKey = ownerId ? mobileCreationDraftKey(ownerId, agentCardGroup?.chatId) : null
  const submittedDeviceId = awaitingDeviceId(draftKey)
  // Every Agent is born with a folder (owner 12-04); the folder decides its computer, in a group and outside one (12-06).
  const place = useNewTaskPlace(agentCardGroup?.chatId ?? null, rows)
  const { machine } = place
  const previous = useRef<{ ownerId: typeof ownerId; machine?: typeof machine }>({ ownerId })
  if (previous.current.ownerId !== ownerId) previous.current = { ownerId }
  if (machine) previous.current.machine = machine
  // The computer chosen before stays while it cannot take work (gone offline, being created on), as it is now: the draft
  // stays and the page says why it cannot send.
  const kept = previous.current.machine && rows.find((row) => row.device.device_id === previous.current.machine!.device.device_id)
  const editingMachine = editingMachineFor(place, kept, submittedDeviceId)
  const target = (busy: boolean, configuration?: CreationConfiguration) => (
    <CreateTarget machine={machine ?? kept} machineLabel={machineLabel}
      conversationKey={`create:${ownerId ?? 'signed-out'}:${agentCardGroup?.chatId ?? ''}`}
      busy={busy} configuration={configuration} place={{ ...place.control, label: place.label }} scopeChatId={agentCardGroup?.chatId ?? null} />
  )

  if (!editingMachine) {
    // Nothing to start in yet: the same form in a group's sheet and on the full page; only the frame around it differs.
    const form = <div className={agentCardGroup ? 'gg-aw gg-phone-group-agent-form gg-aw-create-unavailable' : 'gg-aw gg-aw-create-unavailable'}>
      {target(false)}{place.overlay}
      {place.unavailable && !loading && !error && <>
        <p className="gg-aw-create-blocker" role="status" data-testid="phone-task-folder-missing">{tFlow(agentCardGroup ? 'noGroupComputer' : 'noOnlineComputer')}</p>
        <PhoneHostSetupEntry />
      </>}
    </div>
    if (agentCardGroup) return form
    return <AgentWatchScreen title={translateSessionMessage('session.newTask')} onBack={onBack} testId="agent-watch-create-page" bodyFill>
      <div className="gg-aw-create-empty">
        <ComposerEmptyHero hint={tFlow('chooseRunLocation')} draftKey={draftKey ?? ''} starters={NO_STARTERS} />
        {form}
      </div>
    </AgentWatchScreen>
  }
  return (
    <CreateOnMachine
      key={ownerId ?? 'signed-out'}
      device={editingMachine.device}
      folder={place}
      cwd={place.cwd}
      draftKey={draftKey}
      overlay={place.overlay}
      target={target}
      agentCardGroup={agentCardGroup}
      onBack={onBack}
      onCreated={(...created) => {
        place.remember(ownerId)
        onCreated(editingMachine.device, ...created)
      }}
    />
  )
}

/** Device choices change catalogs while retaining the existing composer and native composition. */
function CreateOnMachine({
  device,
  cwd,
  draftKey,
  overlay,
  target,
  folder,
  agentCardGroup,
  onBack,
  onCreated,
}: {
  device: Device
  folder: Pick<ReturnType<typeof useNewTaskPlace>, 'placeReady' | 'pickerOpen' | 'askFolder' | 'consumePickedForSend'>
  /** The shared control row is locked while a creation is in flight or unconfirmed. */
  target: (busy: boolean, configuration?: CreationConfiguration) => ReactNode
  /** The folder this task starts in (one of my folders mounted on the group); none = the machine's task workspace. */
  cwd?: string
  draftKey: string | null
  overlay?: ReactNode
  agentCardGroup: AgentCardGroup | null
  onBack?: () => void
  /** firstPrompt: absent only when retrying a stored phone attempt from before the first prompt carried its id. */
  onCreated: CreatedHandler
}) {
  const { t } = useTranslation('main')
  const { t: tFlow } = useTranslation('mobileTaskFlow')
  const { t: tc } = useTranslation('common')
  const inSheet = agentCardGroup !== null
  const { label: machineLabel } = useMachineLabel()
  const ownerId = useAuth().user?.id ?? null
  const phone = isPhoneDevice(device)
  const online = device.is_online && (!phone || isAgentHostDevice(device))
  const draft = useRef<ReturnType<typeof bindCreationDraft> | null>(null)
  // Completion still settles the real request after leaving; only this page may navigate or alter its composer.
  const page = useMemo(() => ({ active: true, deviceId: device.device_id, ownerId }), [device.device_id, ownerId])
  useEffect(() => {
    page.active = true
    return () => { page.active = false }
  }, [page])
  // #7199 在睡着的云电脑上新建 = 叫醒它;醒了(在线)选项照常读出来。
  const { issue: wakeIssue, dropped: wakeDropped, retry: retryWake } = useCloudComputerWake(device)
  const catalogKey = JSON.stringify([ownerId, device.device_id, phone])
  const via = phone ? 'phone' as const : 'machine' as const
  // 机器离线时不发 RPC(与会话页同一条):发过去只会等到超时,而超时长得像「机器没响应」。
  const optionsReading = useReplica(sessionCreateOptions, online ? [device.device_id, via] : null)
  const options = optionsReading.state === 'value' ? optionsReading.value : null
  const optionsReadError = optionsReading.state === 'error' ? optionsReading.error : null
  const optionsError = optionsReadError && messageForUser(optionsReadError, { fallback: t('agentWatch.create.optionsFailed') })
  // Read before, read again failed: the options stay offered, the failure is said with the same retry (❌ shown as current).
  const optionsFailure = refreshFailure(optionsReading)
  useEffect(() => {
    if (optionsFailure) rendererLogger('phone/create-options').warn(safeErrorDiagnostic(optionsFailure), 'operation failed')
  }, [optionsFailure])
  /** 没确认完的那次创建(本机发件记录,同步读):带附件的那一次,或手机上的那一次;沿用它的选择,发的也只能是它。 */
  const storedAttempt = useMemo(() => phone && ownerId ? readPhoneSessionCreate(ownerId, device.device_id) : null, [phone, ownerId, device.device_id])
  const [attempt, setAttempt] = useState<{ key: string; value: SessionpageSessionCreateRequest | null } | null>(null)
  const phoneAttempt = attempt?.key === catalogKey ? attempt.value : storedAttempt
  const setPhoneAttempt = (value: SessionpageSessionCreateRequest | null) => setAttempt({ key: catalogKey, value })
  const submittedAttempt = (draftKey ? createdAwaitingFiles.get(draftKey)?.request : null) ?? phoneAttempt
  const attachmentAdapter = useMemo(() => draftKey ? createAttachmentDraftAdapter(draftKey) : undefined, [draftKey])
  const [choice, setChoice] = useState<{ key: string; value: CreateSelection | null } | null>(null)
  const chosen = choice?.key === catalogKey ? choice.value : null
  const setChosen = (value: CreateSelection | null) => setChoice({ key: catalogKey, value })
  /** 与桌面创建框同一条：明确点选的自家默认不被自动默认覆盖；换 harness 后重算。 */
  const modelTouched = useRef(submittedAttempt !== null)
  const modelScope = useRef(catalogKey)
  if (modelScope.current !== catalogKey) { modelScope.current = catalogKey; modelTouched.current = submittedAttempt !== null }
  const derived = options ? (submittedAttempt ? submittedCreationSelection(submittedAttempt) : initialSelection(options)) : null
  const picked = chosen ?? derived ?? NO_SELECTION
  // 展示不由手机选:那台电脑按自己的「终端」开关定。
  const harness = picked.harness
  const model = picked.model
  const modelsReading = useReplica(sessionCreateModels, online && harness ? [device.device_id, harness, null, model, via] : null)
  // 同一家同一腿只是换模型时**不清空**清单(清了会闪没,reconcile 还会把刚选的模型清掉):新读数到之前画上一份。
  const [keptModels, setKeptModels] = useState<{ key: string; value: SessionpageSessionCreateModels } | null>(null)
  const lastModels = keptModels?.key === catalogKey ? keptModels.value : null
  if (modelsReading.state === 'value' && modelsReading.value !== lastModels) setKeptModels({ key: catalogKey, value: modelsReading.value })
  const models = modelsReading.state === 'value' ? modelsReading.value : lastModels && lastModels.harness === harness ? lastModels : null
  const modelsState: 'idle' | 'loading' | 'ready' | 'failed' = !online || !harness ? 'idle' : modelsReading.state === 'value' ? 'ready' : modelsReading.state === 'error' ? 'failed' : 'loading'
  // A submitted creation is sent as it was: its selection stays (the controls are locked meanwhile).
  const selection = submittedAttempt && !chosen ? picked : reconcileModel(picked, models, modelTouched.current, options?.lastUsed)
  /** 正在建的那句话;建成或失败后清空。它同时也是线程里唯一那条(乐观显示的)用户消息。 */
  const [pendingText, setPendingText] = useState<string | null>(null)
  const [createError, setCreateError] = useState<string | null>(null)
  // Opening the model menu reads the list again (what the machine offers may have changed since).
  const refreshModelList = () => {
    if (!online || !harness || modelsReading.state === 'unknown') return
    // The menu only needs the list: the directory entry (no model) is read again, its list put into the entry shown.
    // Reading the selected model's entry again would run its effort probe again.
    const shown = sessionCreateModels.at(device.device_id, harness, null, model, via)
    const directory = [device.device_id, harness, null, null, via] as const
    void sessionCreateModels.refresh(...directory)
      .then(() => sessionCreateModels.fetch(...directory))
      .then((next) => {
        if (model === null) return
        shown.set((current) => current && {
          ...current, models: next.models, harnessState: next.harnessState, harnessReason: next.harnessReason, guguReason: next.guguReason,
        })
      }, () => undefined)
  }

  const blocker = options ? createBlocker(options, selection) : null
  const readingModelDefault = (!!cwd || !modelTouched.current) && (!models || models.harness !== harness) && modelsState !== 'failed'
  const modelNeedsSignIn = !phoneAttempt && createModelNeedsSignIn(selection, models)
  const modelReadFailed = !!cwd && modelsState === 'failed' && !models
  const modelNotice = modelReadFailed ? tFlow('modelCatalogFailed')
    : modelNeedsSignIn ? (models?.harnessAuthExpired ? tFlow('errors.modelAuthExpired')
      : phone ? tFlow('errors.modelRequired') : t('agentWatch.create.modelHarnessState.auth-required'))
    : readingModelDefault ? t('agentWatch.create.modelLoading') : null
  const creating = pendingText !== null
  // The native retry journal is device-wide. A different group must never resume that request.
  const otherGroupAttempt = agentCardGroup !== null && phoneAttempt !== null && phoneAttempt.chatId !== agentCardGroup.chatId
  const canAskForFolder = !folder.placeReady && online && !phone && !creating && !otherGroupAttempt
  const canSubmit = folder.placeReady && !otherGroupAttempt && !modelReadFailed && online && options !== null && optionsError === null && blocker === null && !readingModelDefault && !modelNeedsSignIn
  const reloadOptions = () => {
    setChosen(null)
    void sessionCreateOptions.refresh(device.device_id, via)
    if (harness) void sessionCreateModels.refresh(device.device_id, harness)
  }

  const messages = useMemo<ThreadMessageLike[]>(
    () => (pendingText ? [{ role: 'user', content: [{ type: 'text', text: pendingText }] }] : []),
    [pendingText],
  )

  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    isRunning: creating,
    adapters: { attachments: attachmentAdapter?.attachments },
    messages,
    convertMessage: (message) => message,
    onNew: async (message: AppendMessage) => {
      const originalText = message.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n')
      const files = message.attachments ?? []
      const text = originalText.trim()
      const submittedDraft = draft.current
      // Where this draft keeps what its card already put into a chat's folder, across a try that made no session.
      const creationDraft = draftKey ? composerDrafts.forKey(draftKey) : null
      submittedDraft?.hold(originalText, files)
      // 还没读到选项 / 还有拦着的原因 → 如实报,❌ 不带着空 projectId 发过去让机器来拒。
      if (!folder.placeReady || !online || !options || optionsError || blocker || readingModelDefault || modelNeedsSignIn || modelReadFailed || otherGroupAttempt) {
        setCreateError(blocker ? t(`agentWatch.create.blocked.${blocker}`) : modelNotice ?? t('agentWatch.create.blocked.loading'))
        runtime.thread.composer.setText(originalText)
        await submittedDraft?.restore(originalText, files)
        return
      }
      setCreateError(null)
      setPendingText(text)
      const sentAt = Date.now()
      let submittedPhoneRequest: SessionpageSessionCreateRequest | null = null
      try {
        if (!ownerId) throw Object.assign(new Error(tFlow('errors.signInToCreate')), { code: 'local_signInToCreate' })
        if (phoneAttempt && phoneAttempt.prompt !== text) throw Object.assign(new Error(tFlow('errors.sendOriginalFirst')), { code: 'local_sendOriginalFirst' })
        const originals = files.map((entry) => {
          if (!entry.file) throw new Error(translateSessionMessage('composer.attachmentUploadFailed'))
          return entry.file
        })
        // An already created session keeps its first-turn destination on retry.
        const awaiting = draftKey ? createdAwaitingFiles.get(draftKey) : undefined
        const desktopFolder = !phone && cwd && !awaiting ? await prepareDesktopFolder(device.device_id, cwd) : undefined
        // A first turn that lands as a card in a chat (on a computer) takes its files into that chat's folder before the
        // session exists; one already there from a try that made no session is not placed again (the draft's record for
        // that chat). Any other first turn with files is sent once the session and its agent's DM exist: the session is
        // created with none (`fileNames`), the files go into the DM, then the turn goes as any later one.
        const card = !phone && agentCardGroup && text && originals.length ? agentCardGroup.chatId : null
        const cardFiles = card
          ? await placeFolderFiles(originals, { chatId: card, owner: ownerId! }, creationDraft ? creationDraft.cardFilesIn(card) : new Map())
          : []
        const later = originals.length > 0 && !card
        const request: SessionpageSessionCreateRequest = awaiting?.request ?? phoneAttempt ?? {
          ...(phone ? { clientRequestId: crypto.randomUUID() } : {}),
          // 手机任务宿主跑它自己报的那个工作区;电脑上不带 = 那台的任务工作区(或 cwd 那个文件夹)。
          ...(phone && options.projects[0] ? { projectId: options.projects[0].id } : {}),
          ...desktopFolder,
          harness: selection.harness!,
          prompt: withFileLinkLines(text, cardFiles),
          // The host admits the first prompt under this id; the page's optimistic first bubble uses the same one.
          initialMessageId: crypto.randomUUID(),
          ...(selection.model ? { model: selection.model } : {}),
          ...(selection.permissionMode ? { permissionMode: selection.permissionMode } : {}),
          ...(selection.effort ? { effort: selection.effort } : {}),
          ...(creationThinking(models, selection).fastMode !== undefined ? { fastMode: creationThinking(models, selection).fastMode } : {}),
          ...(agentCardGroup ? { chatId: agentCardGroup.chatId, taskChatId: agentCardGroup.chatId } : {}),
          ...(later ? { fileNames: originals.map((file) => file.name || 'file') } : {}),
        }
        if (phone && !awaiting) {
          rememberPhoneSessionCreate(ownerId!, device.device_id, request)
          submittedPhoneRequest = request
          setPhoneAttempt(request)
        }
        const result = awaiting?.result ?? await (phone ? createPhoneSession : createSession)(device.device_id, request)
        // That machine's last-used set changed: the next new session there starts from it.
        void sessionCreateOptions.refresh(device.device_id)
        if (phone && !awaiting) {
          if (!result.session?.supported || result.session.conversationId !== result.conversationId) throw Object.assign(new Error(tFlow('errors.taskRecordIncomplete')), { code: 'local_taskRecordIncomplete' })
          forgetPhoneSessionCreate(ownerId!, device.device_id, request)
          if (page.active) setPhoneAttempt(null)
        }
        let firstPrompt = request.initialMessageId ? { id: request.initialMessageId, text, sentAt } : undefined
        if (later) {
          const sent = await sendFirstTurnAfterCreation({ draftKey, deviceId: device.device_id, phone, request, result, files: originals, text })
          firstPrompt = { id: sent.id, text, sentAt }
        }
        submittedDraft?.accepted(originalText, files)
        creationDraft?.completeHandoff()
        if (page.active) onCreated(result.session ?? toSessionSummary(result, selection.harness!, new Date().toISOString()), firstPrompt, result)
      } catch (err) {
        const code = err instanceof SessionpageRpcError ? err.code : err instanceof Error && 'code' in err && typeof err.code === 'string' ? err.code : null
        // Host errors may include private paths. Log only a locally declared code;
        // preserve the original error for the existing retry and user-error contract.
        createLog.warn(creationFailureDiagnostic(code), 'create session failed')
        if (phone && ownerId && submittedPhoneRequest && code === 'phone_create_rejected') {
          // The host explicitly proved it rejected before any durable provision was admitted.
          forgetPhoneSessionCreate(ownerId, device.device_id, submittedPhoneRequest)
          if (page.active) setPhoneAttempt(null)
        }
        if (!page.active) return
        setPendingText(null)
        // 签咕咕额度被拒:那台机器报的是原因码(#7103),按原因说(与新建框咕咕那一组同一份文案)。
        const gugu = guguReasonInText(code)
        const fallback = phone && code === 'host_call_timeout' ? tFlow('errors.createUnconfirmed')
          : code === 'local_signInToCreate' ? tFlow('errors.signInToCreate')
          : code === 'local_sendOriginalFirst' ? tFlow('errors.sendOriginalFirst')
          : code === 'local_taskRecordIncomplete' ? tFlow('errors.taskRecordIncomplete')
          : code === 'harness_install_failed' ? t('agentWatch.create.agentInstallFailed')
          : code === 'harness_runtime_missing' ? t('agentWatch.create.agentRuntimeMissing')
          : gugu ? guguReasonText(gugu, translateSessionMessage)
          : files.length ? t('agentWatch.composer.sendFailed') : t(`agentWatch.create.failure.${remoteFailureKind(code)}`)
        setCreateError(messageForUser(err, { fallback }))
        // 把那句话还回去。assistant-ui 发送时已经清空了输入框,这一步不做就等于吞掉用户输入。
        await submittedDraft?.restore(phoneAttempt?.prompt ?? originalText, files)
        if (!submittedDraft && !runtime.thread.composer.getState().text) runtime.thread.composer.setText(phoneAttempt?.prompt ?? originalText)
      }
    },
  })

  const editorApi = useRef<PromptEditorRef | null>(null)
  // The same one row of phone actions as a group chat (owner 12-06: one input in and outside groups).
  const expressions = useSessionComposerExpressions(editorApi, !creating, JSON.stringify([device.device_id, draftKey]), true)
  const replaceAttachment = draftKey && attachmentAdapter && !createdAwaitingFiles.has(draftKey) && !creating
    ? async (id: string, file: File, caption: string) => {
        const composer = runtime.thread.composer
        if (!page.active || createdAwaitingFiles.has(draftKey) || !composer.getState().attachments.some((entry) => entry.id === id)) {
          throw new Error(translateSessionMessage('composer.attachmentUploadFailed'))
        }
        await attachmentAdapter.replace(id, file, (next) => composer.addAttachment(next))
        if (!composer.getState().attachments.some((entry) => entry.id === id && entry.file === file)) {
          throw new Error(translateSessionMessage('composer.attachmentUploadFailed'))
        }
        if (caption && page.active) editorApi.current?.insertText(caption, 'end')
      }
    : undefined

  useEffect(() => {
    if (!draftKey) return
    const binding = bindCreationDraft(runtime.thread.composer, draftKey)
    void binding.ready.catch((error) => { if (draft.current === binding) setCreateError(messageForUser(error, { fallback: t('agentWatch.create.failed'), scope: 'phone/create-draft' })) })
    draft.current = binding
    return () => {
      binding.dispose()
      if (draft.current === binding) draft.current = null
    }
  }, [draftKey, runtime.thread.composer, t])

  useEffect(() => {
    if (!otherGroupAttempt && phoneAttempt && pendingText === null && !runtime.thread.composer.getState().text) runtime.thread.composer.setText(phoneAttempt.prompt)
  }, [otherGroupAttempt, phoneAttempt, pendingText, runtime.thread.composer])

  const composer = runtime.thread.composer
  const { consumePickedForSend } = folder
  useEffect(() => {
    if (!canSubmit || creating || !consumePickedForSend()) return
    composer.send()
  }, [canSubmit, composer, consumePickedForSend, creating])
  const beforeSubmit = () => {
    if (!canAskForFolder) return canSubmit
    folder.askFolder()
    return false
  }

  // The empty thread is the desktop New agent page's empty state (owner 12-05): its ink drawing, its hint and its
  // starters, which put their sentence into the composer below (never send it). No composer (no folder yet), no starters.
  const starters = online ? starterKeys(!!cwd) : NO_STARTERS
  const Welcome = useMemo(() => function CreateWelcome() {
    return <div className="aui-thread-welcome-root gg-aw-create-intro">
      <ComposerEmptyHero hint={translateSessionMessage('session.newTaskHint')} draftKey={draftKey ?? ''} testId="agent-watch-create-hero"
        starterTestId="agent-watch-create-starter" onStarter={(prompt) => composer.setText(prompt)}
        starters={draftKey ? starters.map((key) => ({ label: translateSessionMessage(key), prompt: translateSessionMessage(key) })) : []} />
    </div>
  }, [composer, draftKey, starters])

  const errorNotice = createError ? (
    <div
      className="gg-aw-action-error"
      data-testid="agent-watch-create-error"
      role="alert"
      aria-live="assertive"
    >
      <span className="gg-aw-action-error-title">{t('agentWatch.create.failed')}</span>
      <div className="gg-aw-action-error-detail">{createError}</div>
      <Button
        variant="ghost"
        size="sm"
        data-testid="agent-watch-create-error-dismiss"
        onClick={() => setCreateError(null)}
      >
        {t('agentWatch.composer.dismiss')}
      </Button>
    </div>
  ) : null

  // 「为什么还不能发」钉在输入框上方,与失败横幅同一位置 —— 人看输入框时它就在眼前。
  // ⚠️ 这是**说明**,不是错误:机器上没项目是常态,❌ 不用报错的红。
  const blockerNotice = folder.placeReady && options && (blocker || modelNotice) ? (
    <div className="gg-aw-create-blocker" data-testid="agent-watch-create-blocker" data-blocker={blocker ?? (modelNeedsSignIn ? 'model_auth_required' : 'loading_model')}>
      {blocker ? t(`agentWatch.create.blocked.${blocker}`) : modelNotice}
    </div>
  ) : null
  const pendingCreationNotice = otherGroupAttempt ? (
    <div className="gg-aw-create-blocker" role="status">{tFlow('groupCreationPendingElsewhere')}</div>
  ) : submittedAttempt && !creating ? (
    <div className="gg-aw-create-blocker" role="status" data-testid="agent-watch-create-pending">
      <div>{tFlow('pendingCreation')}</div>
      <details>
        <summary className="min-h-[var(--control-h-touch)] cursor-pointer py-3">{tFlow('originalTask')}</summary>
        <div className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words">{submittedAttempt.prompt}</div>
      </details>
    </div>
  ) : null
  const optionsNotice = folder.placeReady && online && (!options || optionsFailure) ? (
    <div className={optionsFailure ? 'gg-aw-action-error' : 'gg-aw-create-blocker gg-aw-create-birth-group'} role={optionsFailure ? 'alert' : 'status'} data-testid={optionsFailure ? 'agent-watch-create-options-error' : 'agent-watch-create-options-loading'}>
      <span>{optionsFailure ? t('agentWatch.create.optionsFailed') : t('agentWatch.create.loadingOptions')}</span>
      <Button variant="ghost" size="sm" onClick={reloadOptions} data-testid="agent-watch-create-options-retry">{t('agentWatch.timeline.reload')}</Button>
    </div>
  ) : null

  // 派到哪个群里:与上面同一种说明口气。
  const groupRecoveryNotice = !agentCardGroup && phoneAttempt?.chatId ? (
    <div className="gg-aw-create-blocker gg-aw-create-birth-group" data-testid="agent-watch-create-agent-card-group">
      <span>{tFlow('resumeGroupCreation')}</span>
    </div>
  ) : null

  // 上次那一套有几格这次没沿用上:说一句为什么变了(behavior mobile-session-view),与上面那句同一种说明口气。
  /** 人动过选择没有 —— 动过之后「上次那一套没沿用上」就不再说(那是人自己的改动)。 */
  const dropped = options && chosen === null ? lastUsedDropped(options, selection) : []
  const lastUsedNotice = folder.placeReady && dropped.length > 0 ? (
    <div className="gg-aw-create-blocker" data-testid="agent-watch-create-last-used" data-dropped={dropped.join(' ')}>
      {t('agentWatch.create.lastUsedDropped', {
        items: dropped.map((item) => t(LAST_USED_ITEM_LABEL_KEYS[item])).join(t('agentWatch.create.lastUsedJoiner')),
      })}
    </div>
  ) : null

  /*
   * 「正在开会话 / 正在读选项」摆在页头状态位(与会话页页头的状态词同一个位置),
   * ❌ 不再在输入框上方另起一条带子 —— 那一行把输入框往上顶、和页头各说一半(owner 2026-09-24 真机)。
   * 选项还没读回来时仍要说一句:机器端刚重启要做全机依赖探测,可能几十秒,
   * 不说「在读」,页面与「什么都选不了」长得一模一样(owner 2026-09-15 真机)。
   */
  const busyLabel = creating
    ? t('agentWatch.create.creating')
    : folder.placeReady && online && !options && !optionsError
      ? t('agentWatch.create.loadingOptions')
      : null
  // Not reachable: the machine's state is the header subtitle (owner 11-08), ❌ a line under the header.
  const cloudAsleep = device.cloud_computer === 'asleep' || device.cloud_computer === 'waking'
  const wakeCredit = wakeCreditPrompt(wakeIssue?.kind, online)
  const wakeFailure = cloudAsleep ? wakeIssue : null
  const connection = online ? 'online' as const : connectionStateOf({ answering: false, deviceOnline: device.is_online, cloudWaking: cloudAsleep, cloudWakeFailed: wakeFailure !== null })
  const subtitle = connection !== 'online' ? (
    <ConnectionStatus
      state={connection}
      word={wakeFailure ? tc('connection.unreachable') : undefined}
      subject={machineLabel(device)}
      lastSeenAt={device.last_seen_at}
      detail={wakeCredit?.text ?? (wakeFailure ? tc(`cloudComputer.reason.${wakeFailure.kind}`) : null)}
      testId="agent-watch-connection-status"
    />
  ) : busyLabel ? (
    <span className="gg-aw-head-status" role="status" data-testid="agent-watch-create-status">
      <LiveGlyph state="busy" />
      <span>{busyLabel}</span>
    </span>
  ) : null

  const actions = <CloudWakeAction credit={wakeCredit} retry={cloudAsleep && (wakeIssue || wakeDropped) ? retryWake : undefined} />
  const controls = <div className="gg-aw-thread-extras">
    {errorNotice}
    {optionsNotice}
    {online && harness && modelsReading.state === 'value'
      ? <RefreshFailed reading={modelsReading} /> : null}
    {blockerNotice}
    {pendingCreationNotice}
    {lastUsedNotice}
    {groupRecoveryNotice}
    {target(creating || (submittedAttempt !== null && !otherGroupAttempt), {
      options, selection, models, modelsState,
      onOpenModels: refreshModelList,
      onChange: (next, modelPicked) => {
        modelTouched.current = next.harness === selection.harness && (modelTouched.current || modelPicked === true)
        setChosen(next.model !== selection.model || next.harness !== selection.harness
          ? { ...next, fastMode: false } : next)
      },
    })}
  </div>
  const form = <AssistantRuntimeProvider runtime={runtime}>
    <div className={inSheet ? 'gg-aw gg-phone-group-agent-form gg-aw-create-host' : 'gg-aw-thread-host gg-aw-create-host'} data-testid="agent-watch-create-thread">
      {inSheet && <>{subtitle && !optionsNotice && <div className="gg-phone-group-agent-status">{subtitle}{actions}</div>}{controls}</>}
      {/* The folder menu, in a group's sheet and on the full page alike (outside a group a task is born with a folder too). */}
      {overlay}
      <ComposerExtrasProvider phoneExpressions={expressions.expressions} editorApiRef={editorApi} replaceAttachment={replaceAttachment} composer={VoiceChatComposer} beforeSubmit={beforeSubmit}
        placeholder={t('agentWatch.create.placeholder')} extras={null} above={inSheet ? undefined : controls}>
        {inSheet
          ? <ThreadComposer autoFocus={false} submitOnEnter={false} sendDisabled={folder.pickerOpen || (!canSubmit && !canAskForFolder)} />
          : <Thread components={{ Welcome }} autoFocus={false} submitOnEnter={false} sendDisabled={folder.pickerOpen || (!canSubmit && !canAskForFolder)} />}
      </ComposerExtrasProvider>
      {expressions.panel}
    </div>
  </AssistantRuntimeProvider>

  return inSheet ? form : (
    <AgentWatchScreen title={translateSessionMessage('session.newTask')} subtitle={subtitle} actions={actions}
      onBack={onBack} testId="agent-watch-create-page" bodyFill>
      {form}
    </AgentWatchScreen>
  )
}
