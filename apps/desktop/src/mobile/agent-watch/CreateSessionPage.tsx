import { useStableHandler } from '@/hooks/useStableHandler'
import { myMounts } from '@/lib/groups/groupMounts'
import { observer } from 'mobx-react-lite'
import { PhoneExpertPicker } from './PhoneExpertPicker'
import { expertCatalog, isInstalled } from '@/lib/experts'
import { expertChoices, pickExpert } from '@renderer/features/sessions/expert-choice'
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
  SessionpageSessionSummary,
  SessionpageSessionCreateRequest,
  SessionpageSessionCreateResult,
} from '@gugu/session-core/session-record/contract'
import type { PromptEditorRef } from '@gugu/session-ui/react/components'
import { ThreadComposer } from '@/components/assistant-ui/thread.aui'
import { ComposerExtrasProvider } from '@/components/assistant-ui/composer-extras'
import { Button } from '@/components/ui/Button'
import { RefreshFailed } from '@/components/ui/RefreshFailed'
import { platform } from '@/platform'
import { openCloudComputerOnPhone, useCloudComputerEntry } from '@/components/cloudComputer/entry'
import { agentOpensFiles, isAgentHostDevice, isPhoneDevice, opensFile } from '@gugu/core/cloud/devices'
import { useAuth } from '@/store/auth'
import { useDevicesStore } from '@/store/devicesContext'
import { usePhoneAgentRetirement, usePhoneAgentsOffered } from '@/lib/devices/phoneAgentsOffered'
import { forgetPhoneSessionCreate, readPhoneSessionCreate, rememberPhoneSessionCreate } from '../local-agent/phoneSessionCreate'
import { AgentWatchNote, AgentWatchScreen } from '../../components/session-watch/AgentWatchChrome'
import { LiveGlyph } from '../../components/session-watch/StatusGlyph'
import { useMachineLabel } from '../../components/session-watch/useMachineLabel'
import { visibleMachines } from '../../components/session-watch/machine-list'
import { createMachines, type CreateMachine } from '../../components/session-watch/create-target'
import { CreateTarget, type CreationConfiguration } from '../../components/session-watch/CreateTarget'
import { DeviceDirectoryRetry } from '../../components/session-watch/DeviceDirectoryRetry'
import { PhoneHostSetupEntry } from '../../components/session-watch/PhoneHostSetupEntry'
import { ConnectionStatus } from '@/components/connection/ConnectionStatus'
import { connectionStateOf } from '@/components/connection/connectionState'
import { cloudComputerRetryHelps } from '@gugu/core/cloud/cloudComputer'
import { CloudWakeAction } from '../../components/session-watch/CloudWakeAction'
import { useCloudComputerWake } from '../../hooks/useWakeCloudComputer'
import { CloudWakeSteps } from '../../components/cloudComputer/WakeSteps'
import { guguReasonDetailInText, guguReasonInText, remoteFailureKind } from '@gugu/session-core/session-record/contract'
import { withFileLinkLines, type LinkedFolderFile } from '@gugu/core/shared/ui/fileLinkLines'
import { guguReasonText } from '@renderer/features/sessions/gugu-reason'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { SessionpageRpcError, createSession, ensureAgentChatOn, machineRpc } from '../../components/session-watch/sessionpage-rpc'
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
import { Sheet } from '@/components/ui/Sheet'
import { useNewTaskPlace } from '../chat/usePhoneGroupTaskFolder'
import { useCreationIdentity } from '@renderer/features/sessions/creation-identity'
import { AgentCreationBody, CreationRoleSetting, CreationSetting } from '@renderer/features/sessions/agent-creation-body'
import { resourceLimitMessage } from '@gugu/core/cloud/resourceLimit'
import { AgentCapacity } from '@/components/usage/AgentCapacity'
import { useAgentLimit } from '@/lib/usage/useLimitItems'
import { resourceUsage } from '@/lib/usage/resources'
import { MemoryReadFailed, agentPlaceTriggerClassName } from '@renderer/features/sessions/agent-place'
import { Folder, Shield, Sparkles } from '@/lib/icons'
import { PhoneAgentsGlyph } from '../composer/PhoneSessionGlyphs'
import { Unknown } from '@/components/ui/Unknown'
import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { confirmNewAgent } from '../../lib/groups/inviteConfirm'
import '../../components/session-watch/session-flow-catalog'
import '../../components/session-watch/agent-watch.css'
import '../../components/session-watch/phone-conversation.css'
import {
  createBlocker,
  createPermissionModes,
  createModelNeedsSignIn,
  runsOnOwnSignIn,
  withPickedModel,
  initialSelection,
  lastUsedDropped,
  reconcileModel,
  selectedModelName,
  submittedCreationSelection,
  type CreateSelection,
  type LastUsedItem,
} from '../../components/session-watch/create-session-form'

const createLog = rendererLogger('mobile/agent-watch')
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
  // The new session's first message, under the id the opened session draws it by. A phone takes only the request's own id
  // (a UUID, made once with it): a try after a lost answer is the same message.
  const sent = await enqueueSessionInput({ deviceId, sessionId: result.conversationId, text: withFileLinkLines(text, linked), queued: false,
    id: phone ? request.initialMessageId : creationMessageId({ id: result.conversationId, initialMessageId: undefined }, 0) })
  if (draftKey) createdAwaitingFiles.delete(draftKey)
  return sent
}

type CreatedHandler = (session: SessionpageSessionSummary, firstPrompt: FirstPrompt | undefined, result?: SessionpageSessionCreateResult) => void

type AgentCardGroup = { chatId: string }
type CreateSessionPageProps = {
  onBack?: () => void
  onCreated: (device: Device, ...created: Parameters<CreatedHandler>) => void
}

export function GroupCreationPage({ group, onClose, onCreated }: { group: AgentCardGroup; onClose: () => void; onCreated: CreateSessionPageProps['onCreated'] }) {
  // The microphone's permission notice stays actionable above this page, without dismissing the draft.
  return <Sheet fullScreenMobile focusFrame backgroundInteractive closeOnBackdrop={false} zIndex="var(--z-non-modal-sheet-backdrop)"
    onClose={onClose} ariaLabel={translateSessionMessage('session.newTask')} testId="phone-group-agent-sheet">
    <CreateSessionPage agentCardGroup={group} onBack={onClose} onCreated={onCreated} />
  </Sheet>
}

/**
 * The machine the page reads options from and creates on: the chosen place's. One chosen before stays while it cannot take
 * work (a pending send only on its original machine). No place (still being read, or none yet) = no machine, ❌ some other
 * online computer standing in: a send then asks for the folder, which decides the computer (the desktop's rule).
 */
function editingMachineFor(place: Pick<ReturnType<typeof useNewTaskPlace>, 'machine'>, kept: CreateMachine | undefined, submittedDeviceId: string | null) {
  if (place.machine) return place.machine
  if (submittedDeviceId) return kept?.device.device_id === submittedDeviceId ? kept : undefined
  return kept
}

export function CreateSessionPage({ agentCardGroup = null, onBack, onCreated }: CreateSessionPageProps & { agentCardGroup?: AgentCardGroup | null }) {
  const { t } = useTranslation('main')
  const ownerId = useAuth().user?.id ?? null
  const { devices: hosts, phones, loading, error } = useDevicesStore()
  const { isHome, label: machineLabel } = useMachineLabel()
  const phoneAgents = usePhoneAgentsOffered()
  const retiring = !!usePhoneAgentRetirement()
  // A phone that runs agents is among `hosts` too: where phone agents are retiring, no phone is a place for a new one.
  const devices = useMemo(() => [...new Map([...hosts, ...(phoneAgents ? phones ?? [] : [])].map((one) => [one.device_id, one])).values()]
    .filter((one) => !retiring || !isPhoneDevice(one)), [hosts, phones, phoneAgents, retiring])
  const machines = useMemo(() => visibleMachines(devices, isHome), [devices, isHome])
  const rows = useMemo(() => createMachines(machines), [machines])
  const draftKey = ownerId ? mobileCreationDraftKey(ownerId, agentCardGroup?.chatId) : null
  const submittedDeviceId = awaitingDeviceId(draftKey)
  // Every Agent is born with a folder (owner 12-04); the folder decides its computer, in a group and outside one (12-06).
  const place = useNewTaskPlace(agentCardGroup?.chatId ?? null, rows, !loading, draftKey)
  const { machine } = place
  const previous = useRef<{ ownerId: typeof ownerId; machine?: typeof machine }>({ ownerId })
  if (previous.current.ownerId !== ownerId) previous.current = { ownerId }
  if (machine) previous.current.machine = machine
  // The computer chosen before stays while it cannot take work (gone offline, being created on), as it is now: the draft
  // stays and the page says why it cannot send.
  const kept = place.phoneOff ? undefined : previous.current.machine && rows.find((row) => row.device.device_id === previous.current.machine!.device.device_id)
  const editingMachine = editingMachineFor(place, kept, submittedDeviceId)
  const target = (busy: boolean, configuration?: CreationConfiguration) => (
    <CreateTarget machine={machine ?? kept} machineLabel={machineLabel}
      conversationKey={`create:${ownerId ?? 'signed-out'}:${agentCardGroup?.chatId ?? ''}`}
      busy={busy} configuration={configuration} newAgent scopeChatId={agentCardGroup?.chatId ?? null} />
  )

  // Nothing to start in: said above the input, which stays (a send asks for the folder).
  const placeNotice = !loading && error && devices.length === 0 ? (
    <AgentWatchNote title={t('agentWatch.machines.loadFailed')} tone="danger"><DeviceDirectoryRetry /></AgentWatchNote>
  ) : place.readFailed ? <div className="gg-phone-place-read-failed"><MemoryReadFailed shown retry={place.retry} /></div>
  : place.unavailable && !loading && !error ? <NoPlaceNotice group={!!agentCardGroup} phoneAgents={phoneAgents} />
  : place.phoneStart && <PhoneStartNotice {...place.phoneStart} />
  return (
    <CreateOnMachine
      key={ownerId ?? 'signed-out'}
      device={editingMachine?.device ?? null}
      folder={place}
      placeNotice={placeNotice}
      cwd={place.cwd}
      draftKey={draftKey}
      overlay={place.overlay}
      target={target}
      agentCardGroup={agentCardGroup}
      onBack={onBack}
      onCreated={(device, ...created) => {
        place.remember(ownerId)
        onCreated(device, ...created)
      }}
    />
  )
}

/** Device choices change catalogs while retaining the existing composer and native composition. */
const CreateOnMachine = observer(function CreateOnMachine({
  device,
  cwd,
  draftKey,
  overlay,
  target,
  folder,
  placeNotice,
  agentCardGroup,
  onBack,
  onCreated,
}: {
  /** The chosen place's machine; none while the place is unread or not chosen yet (a send asks for the folder). */
  device: Device | null
  folder: Pick<ReturnType<typeof useNewTaskPlace>, 'where' | 'waiting' | 'control' | 'collisionParent' | 'placeReady' | 'unavailable' | 'pickerOpen' | 'askFolder' | 'consumePickedForSend'>
  /** Why there is nothing to start in, said above the input. */
  placeNotice: ReactNode
  /** The shared control row is locked while a creation is in flight or unconfirmed. */
  target: (busy: boolean, configuration?: CreationConfiguration) => ReactNode
  /** The folder this task starts in (one of my folders mounted on the group); none = the machine's task workspace. */
  cwd?: string
  draftKey: string | null
  overlay?: ReactNode
  agentCardGroup: AgentCardGroup | null
  onBack?: () => void
  /** firstPrompt: absent only when retrying a stored phone attempt from before the first prompt carried its id. */
  onCreated: (device: Device, ...created: Parameters<CreatedHandler>) => void
}) {
  const { t } = useTranslation('main')
  const { t: tFlow } = useTranslation('mobileTaskFlow')
  const { t: tc } = useTranslation('common')
  const { label: machineLabel } = useMachineLabel()
  const ownerId = useAuth().user?.id ?? null
  const deviceId = device?.device_id ?? null
  const phone = !!device && isPhoneDevice(device)
  const online = !!device && device.is_online && (!phone || isAgentHostDevice(device))
  const draft = useRef<ReturnType<typeof bindCreationDraft> | null>(null)
  // Completion still settles the real request after leaving; only this page may navigate or alter its composer.
  const page = useMemo(() => ({ active: true, deviceId, ownerId }), [deviceId, ownerId])
  useEffect(() => {
    page.active = true
    return () => { page.active = false }
  }, [page])
  // #7199 在睡着的云电脑上新建 = 叫醒它;醒了(在线)选项照常读出来。
  const { issue: wakeIssue, dropped: wakeDropped, retry: retryWake } = useCloudComputerWake(device)
  const catalogKey = JSON.stringify([ownerId, deviceId, phone])
  const via = phone ? 'phone' as const : 'machine' as const
  // 机器离线时不发 RPC(与会话页同一条):发过去只会等到超时,而超时长得像「机器没响应」。
  const optionsReading = useReplica(sessionCreateOptions, online && deviceId ? [deviceId, via] : null)
  const options = optionsReading.state === 'value' ? optionsReading.value : null
  const optionsReadError = optionsReading.state === 'error' ? optionsReading.error : null
  const readFailedText = (error: unknown) => (error as { code?: unknown }).code === 'server_outdated'
    ? t('agentWatch.create.failure.machine-outdated') : t('agentWatch.create.optionsFailed')
  const optionsError = optionsReadError && messageForUser(optionsReadError, { fallback: readFailedText(optionsReadError) })
  // Read before, read again failed: the options stay offered, the failure is said with the same retry (❌ shown as current).
  const optionsFailure = refreshFailure(optionsReading)
  useEffect(() => {
    if (optionsFailure) rendererLogger('phone/create-options').warn(safeErrorDiagnostic(optionsFailure), 'operation failed')
  }, [optionsFailure])
  /** 没确认完的那次创建(本机发件记录,同步读):带附件的那一次,或手机上的那一次;沿用它的选择,发的也只能是它。 */
  const storedAttempt = useMemo(() => phone && ownerId && deviceId ? readPhoneSessionCreate(ownerId, deviceId) : null, [phone, ownerId, deviceId])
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
  // The list is the machine's for this agent. What depends on a model (its sign-in, efforts, speed, review) is that
  // model's own read: the list's own when none is named.
  const listReading = useReplica(sessionCreateModels, online && harness && deviceId ? [deviceId, harness, null, null, via] : null)
  const list = listReading.state === 'value' ? listReading.value : null
  const pickedReading = useReplica(sessionCreateModels, online && harness && deviceId ? [deviceId, harness, null, model, via] : null)
  const pickedRead = pickedReading.state === 'value' ? pickedReading.value : null
  // A submitted creation is sent as it was: its selection stays (the controls are locked meanwhile).
  const sentAsIs = !!submittedAttempt && !chosen
  // Whether a model on the machine's own sign-in is still kept is its own read's answer: not read, it stays as picked.
  const verdictOwed = !pickedRead && !!list && runsOnOwnSignIn(picked, list)
  // The pick as the list settles it: no model named, or one that cannot run or is no longer offered, becomes the default.
  const settled = sentAsIs || verdictOwed ? picked
    : reconcileModel(picked, list && pickedRead ? withPickedModel(list, pickedRead) : pickedRead ?? list, modelTouched.current, options?.lastUsed)
  // The default it fell back to has a read of its own.
  const modelReading = useReplica(sessionCreateModels, online && harness && deviceId ? [deviceId, harness, null, settled.model, via] : null)
  const modelRead = modelReading.state === 'value' ? modelReading.value : null
  const models = list ? withPickedModel(list, modelRead) : modelRead
  const modelsState: 'idle' | 'loading' | 'ready' | 'failed' = !online || !harness ? 'idle' : models ? 'ready' : listReading.state === 'error' ? 'failed' : 'loading'
  // Until the model's own read is in, its efforts are unknown: the chosen one is kept, not checked against an empty list.
  const unchecked = { ...settled, effort: picked.effort }
  const selection = sentAsIs ? picked : modelRead ? reconcileModel(unchecked, models, modelTouched.current, options?.lastUsed) : unchecked
  /** 正在建的那句话;建成或失败后清空。它同时也是线程里唯一那条(乐观显示的)用户消息。 */
  const [pendingText, setPendingText] = useState<string | null>(null)
  const [createError, setCreateError] = useState<string | null>(null)
  // Opening the model menu reads the list again (what the machine offers may have changed since).
  const refreshModelList = () => {
    if (!online || !harness || !deviceId || listReading.state === 'unknown') return
    // ❌ The picked model's entry: reading it again would run its effort probe again.
    void sessionCreateModels.refresh(deviceId, harness, null, null, via)
  }

  const blocker = options ? createBlocker(options, selection) : null
  const readingModelDefault = (!!cwd || !modelTouched.current) && (!models || models.harness !== harness) && modelsState !== 'failed'
  const modelNeedsSignIn = !phoneAttempt && createModelNeedsSignIn(selection, modelRead)
  // A model that runs on the machine's own sign-in waits for its verdict before it is sent; a failed read leaves it unknown.
  const readingPickedModel = modelReading.state === 'unknown' && !!list && runsOnOwnSignIn(selection, list)
  const modelReadFailed = !!cwd && modelsState === 'failed'
  const modelNotice = modelReadFailed ? tFlow('modelCatalogFailed')
    : modelNeedsSignIn ? (phone ? tFlow(modelRead?.harnessAuthExpired ? 'errors.modelAuthExpired' : 'errors.modelRequired')
      // There is no sign-in from the phone yet: say where the agent signs in.
      : tFlow(modelRead?.harnessAuthExpired ? 'errors.computerSignInExpired' : 'errors.computerSignInRequired', {
        agent: options?.harnesses.find((option) => option.id === harness)?.name ?? harness, device: device ? machineLabel(device) : null,
      }))
    : null
  const creating = pendingText !== null
  // Finishing an admitted session or reconciling a phone request needs no new slot.
  const limit = useAgentLimit(!creating && !submittedAttempt && !!ownerId, !agentCardGroup)
  // The native retry journal is device-wide. A different group must never resume that request.
  const otherGroupAttempt = agentCardGroup !== null && phoneAttempt !== null && phoneAttempt.chatId !== agentCardGroup.chatId
  // No machine yet asks too: the folder decides it. Still reading the place, or no place at all: nothing to ask.
  const canAskForFolder = !limit.full && !folder.placeReady && !folder.waiting && !folder.unavailable && (online || !device) && !phone && !creating && !otherGroupAttempt
  // The market choice may still be installing. Resolve it against this account's actual
  // copy. An old computer or a phone host must never silently create a plain agent.
  const expert = draftKey ? expertChoices.get(draftKey) : null
  const account = useReplica(expertCatalog, expert ? [] : null)
  const installed = expert && account.state === 'value' ? account.value.experts.find(row =>
    expert.marketId ? row.marketId === expert.marketId : row.id === expert.id) : undefined
  const expertNotice = !expert ? null
    : submittedAttempt && submittedAttempt.expertId !== installed?.id ? t('phoneMarket.expertPending')
    : phone || (options && !options.supportsExpert) ? t('phoneMarket.expertComputer')
    : !installed && account.state === 'value' && isInstalled(expert) ? t('phoneMarket.expertRemoved')
    : !installed ? translateSessionMessage(account.state === 'error' || refreshFailure(account) ? 'apps.expertsUnavailable' : 'apps.loading')
    : null
  const canSubmit = !limit.full && !expertNotice && folder.placeReady && !otherGroupAttempt && !modelReadFailed && online && options !== null && optionsError === null && blocker === null && !readingModelDefault && !readingPickedModel && !modelNeedsSignIn
  const reloadOptions = () => {
    if (!deviceId) return
    setChosen(null)
    void sessionCreateOptions.refresh(deviceId, via)
    if (harness) void sessionCreateModels.refresh(deviceId, harness)
  }

  const messages = useMemo<ThreadMessageLike[]>(
    () => (pendingText ? [{ role: 'user', content: [{ type: 'text', text: pendingText }] }] : []),
    [pendingText],
  )

  const identity = useCreationIdentity(true)
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    isRunning: creating,
    adapters: { attachments: attachmentAdapter?.attachments },
    messages,
    convertMessage: (message) => message,
    onNew: submitCreation,
  })
  async function submitCreation(message: Pick<AppendMessage, 'content' | 'attachments'>) {
    const originalText = message.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n')
    const files = message.attachments ?? []
    const text = originalText.trim()
    const resident = !text && !files.length
    const submittedDraft = draft.current
    // Where this draft keeps what its card already put into a chat's folder, across a try that made no session.
    const creationDraft = draftKey ? composerDrafts.forKey(draftKey) : null
    const picks = creationDraft?.picks
    submittedDraft?.hold(originalText, files)
    if (limit.full) {
      runtime.thread.composer.setText(originalText)
      await submittedDraft?.restore(originalText, files)
      return
    }
    // Said before a session is made, ❌ a turn spent on a file its agent cannot open.
    const opened = device ? agentOpensFiles(device) : 'all'
    const unreadFiles = files.some(({ name, file, contentType }) => !opensFile(opened, { name, type: contentType, size: file?.size }))
    // 还没读到选项 / 还有拦着的原因 → 如实报,❌ 不带着空 projectId 发过去让机器来拒。
    if (expertNotice || !device || !folder.placeReady || !online || !options || optionsError || blocker || readingModelDefault || readingPickedModel || modelNeedsSignIn || modelReadFailed || otherGroupAttempt || unreadFiles) {
      setCreateError(expertNotice ?? (unreadFiles ? tFlow(opened === 'text' ? 'errors.phoneReadsTextOnly' : 'errors.phoneReadsNoFiles') : blocker ? t(`agentWatch.create.blocked.${blocker}`) : modelNotice ?? t('agentWatch.create.blocked.loading')))
      runtime.thread.composer.setText(originalText)
      await submittedDraft?.restore(originalText, files)
      return
    }
    setCreateError(null)
    // Asked before anything is created (@@@invite-confirm); a try that already made its agent was asked then. On a no
    // the words and files are back in the box.
    if (agentCardGroup && !(draftKey && createdAwaitingFiles.get(draftKey))) {
      const go = await confirmNewAgent(agentCardGroup.chatId, selection.sandbox).catch((error: unknown) => { setCreateError(messageForUser(error)); return null })
      if (!go) {
        runtime.thread.composer.setText(originalText)
        await submittedDraft?.restore(originalText, files)
        return
      }
    }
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
        ...(installed ? { expertId: installed.id } : {}),
        title: identity.name,
        harness: selection.harness!,
        prompt: withFileLinkLines(text, cardFiles),
        // The host admits the first prompt under this id; the page's optimistic first bubble uses the same one.
        ...(resident ? { resident: true } : { initialMessageId: crypto.randomUUID() }),
        ...(selection.model ? { model: selection.model } : {}),
        ...(selection.permissionMode ? { permissionMode: selection.permissionMode } : {}),
        ...(selection.effort ? { effort: selection.effort } : {}),
        ...(selection.sandbox ? { sandbox: true } : {}),
        ...(creationThinking(models, selection).fastMode !== undefined ? { fastMode: creationThinking(models, selection).fastMode } : {}),
        ...(agentCardGroup ? { chatId: agentCardGroup.chatId, ...(!resident && { taskChatId: agentCardGroup.chatId }) } : {}),
        ...(later ? { fileNames: originals.map((file) => file.name || 'file') } : {}),
      }
      if (phone && !awaiting) {
        rememberPhoneSessionCreate(ownerId!, device.device_id, request)
        submittedPhoneRequest = request
        setPhoneAttempt(request)
      }
      const result = awaiting?.result ?? await createSession(device.device_id, request, phone)
      // That machine's last-used set changed: the next new session there starts from it.
      void sessionCreateOptions.refresh(device.device_id)
      if (phone && !awaiting) {
        if (!result.session?.supported || result.session.conversationId !== result.conversationId) throw Object.assign(new Error(tFlow('errors.sessionRecordIncomplete')), { code: 'local_taskRecordIncomplete' })
        forgetPhoneSessionCreate(ownerId!, device.device_id, request)
        if (page.active) setPhoneAttempt(null)
      }
      // The remote host owns the agent address. Never use a local project lookup for a phone request.
      if (!awaiting && result.session.agent?.userId) void identity.savePhonePicture(result.session.agent.userId)
      let firstPrompt = request.initialMessageId ? { id: request.initialMessageId, text, sentAt } : undefined
      if (later) {
        const sent = await sendFirstTurnAfterCreation({ draftKey, deviceId: device.device_id, phone, request, result, files: originals, text })
        firstPrompt = { id: sent.id, text, sentAt }
      }
      submittedDraft?.accepted(originalText, files)
      void resourceUsage.refresh(null)
      if (draftKey && expert && expertChoices.get(draftKey) === expert) expertChoices.set(draftKey, null)
      if (picks) creationDraft?.completeHandoff(picks)
      // An idle private session has no first turn to open its DM and register the folder.
      // The session already exists. A mount refresh must never turn success into a retry.
      if (page.active && !awaiting && !phone && resident && !request.chatId) {
        void ensureAgentChatOn(device.device_id, { projectId: result.projectId, sessionId: result.conversationId })
          .then(() => myMounts.reread())
          .catch(() => createLog.warn({}, 'idle agent folder refresh failed'))
      }
      if (page.active) onCreated(device, result.session, firstPrompt, result)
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
        : resident && code === 'prompt_empty' ? t('agentWatch.create.failure.first-message-required')
        : code === 'local_signInToCreate' ? tFlow('errors.signInToCreate')
        : code === 'local_sendOriginalFirst' ? tFlow('errors.sendOriginalFirst')
        : code === 'local_taskRecordIncomplete' ? tFlow('errors.sessionRecordIncomplete')
        : code === 'harness_install_failed' ? t('agentWatch.create.failure.agent-install-failed')
        : code === 'harness_runtime_missing' ? t('agentWatch.create.failure.agent-runtime-missing')
        : gugu ? guguReasonText(gugu, translateSessionMessage, null, guguReasonDetailInText(code))
        : files.length ? t('agentWatch.composer.sendFailed') : t(`agentWatch.create.failure.${remoteFailureKind(code)}`)
      const denied = resourceLimitMessage(err)
      if (denied) void resourceUsage.refresh(null)
      setCreateError(denied ?? messageForUser(err, { fallback }))
      // 把那句话还回去。assistant-ui 发送时已经清空了输入框,这一步不做就等于吞掉用户输入。
      await submittedDraft?.restore(phoneAttempt?.prompt ?? originalText, files)
      if (!submittedDraft && !runtime.thread.composer.getState().text) runtime.thread.composer.setText(phoneAttempt?.prompt ?? originalText)
    }
  }

  const submitEmpty = useStableHandler(() => submitCreation({ content: [], attachments: [] }))

  const editorApi = useRef<PromptEditorRef | null>(null)
  const openAgentSheet = useRef<((section?: 'harness' | 'permission') => void) | null>(null)
  // The same one composer and tray as every chat (owner 12-06: one input in and outside groups).
  const phoneTray = { scope: JSON.stringify([deviceId, draftKey]), enabled: !creating }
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
  // If the text, files or expert change while picking a folder, wait for another press (an install can fail meanwhile).
  const asked = useRef<readonly unknown[]>([])
  useEffect(() => {
    if (!canSubmit || creating || !consumePickedForSend() || !unchanged(asked.current, written(composer.getState(), expert?.id))) return
    if (composer.getState().isEmpty) void submitEmpty()
    else composer.send()
  }, [canSubmit, composer, consumePickedForSend, creating, expert?.id, submitEmpty])
  const beforeSubmit = () => {
    if (!canAskForFolder) return canSubmit
    asked.current = written(composer.getState(), expert?.id)
    folder.askFolder()
    return false
  }

  const shownRefusal = limit.full && createError === limit.item?.message ? createError : null
  const errorNotice = createError && !shownRefusal ? (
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
    <div className="gg-aw-create-blocker" data-testid="agent-watch-create-blocker" data-blocker={blocker ?? (modelNeedsSignIn ? 'model_auth_required' : 'model_read_failed')}>
      {blocker ? t(`agentWatch.create.blocked.${blocker}`) : modelNotice}
    </div>
  ) : null
  const pendingCreationNotice = otherGroupAttempt ? (
    <div className="gg-aw-create-blocker" role="status">{tFlow('groupCreationPendingElsewhere')}</div>
  ) : submittedAttempt && !creating ? (
    <div className="gg-aw-create-blocker" role="status" data-testid="agent-watch-create-pending">
      <div>{tFlow('pendingCreation')}</div>
      <details>
        <summary className="min-h-[var(--control-h-touch)] cursor-pointer py-3">{tFlow('originalSession')}</summary>
        <div className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words">{submittedAttempt.prompt}</div>
      </details>
    </div>
  ) : null
  const optionsNotice = folder.placeReady && online && (!options || optionsFailure) ? (
    <div className={optionsFailure ? 'gg-aw-action-error' : 'gg-aw-create-blocker gg-aw-create-birth-group'} role={optionsFailure ? 'alert' : 'status'} data-testid={optionsFailure ? 'agent-watch-create-options-error' : 'agent-watch-create-options-loading'}>
      <span>{optionsFailure ? readFailedText(optionsFailure) : t('agentWatch.create.loadingOptions')}</span>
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
  const cloudAsleep = device?.cloud_computer === 'asleep' || device?.cloud_computer === 'waking'
  const wakeCredit = wakeCreditPrompt(wakeIssue?.kind, online)
  const wakeFailure = cloudAsleep ? wakeIssue : null
  const connection = online || !device ? 'online' as const : connectionStateOf({ answering: false, deviceOnline: device.is_online, cloudWaking: cloudAsleep, cloudWakeFailed: wakeFailure !== null })
  const subtitle = device && connection !== 'online' ? (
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

  const actions = <CloudWakeAction credit={wakeCredit} final={!!wakeIssue && !cloudComputerRetryHelps(wakeIssue.kind)} retry={cloudAsleep && (wakeIssue || wakeDropped) ? retryWake : undefined} />
  const targetBusy = creating || (submittedAttempt !== null && !otherGroupAttempt)
  const engine = options?.harnesses.find(item => item.id === harness)
  const hasTarget = deviceId && online && !(optionsError && !options)
  const missingEngine = !phone && !engine
  const missingModel = !selection.model && (missingEngine || !models || readingModelDefault)
  const canSetPermission = !phone && engine && createPermissionModes(engine, models, modelsState, selection).length > 0
  const controls = <>
    <AgentCapacity limit={limit} refusal={shownRefusal} onArchived={() => {
      if (shownRefusal) setCreateError(current => current === shownRefusal ? null : current)
    }} />
    {errorNotice}
    {optionsNotice}
    {online && harness && listReading.state === 'value'
      ? <RefreshFailed reading={listReading} /> : null}
    {cloudAsleep && device && !online && !wakeIssue && !wakeDropped && <CloudWakeSteps deviceId={device.device_id} />}
    {blockerNotice}
    {pendingCreationNotice}
    {lastUsedNotice}
    {groupRecoveryNotice}
    {placeNotice}
    {expertNotice && <p role="status" className="gg-aw-create-blocker">{expertNotice}</p>}
    <div className="agent-creation-settings" data-testid="phone-task-target-caption">
      <CreationSetting field="place" missing={!deviceId}>
        <ButtonPrimitive className={agentPlaceTriggerClassName} data-testid="phone-task-target-place"
          aria-label={folder.waiting ? translateSessionMessage('groupAgent.chooseFolder') : placeLabel(folder.where) ?? translateSessionMessage('groupAgent.chooseFolder')}
          data-collision-path={folder.collisionParent ? '' : undefined} aria-expanded={folder.control.open}
          disabled={targetBusy || folder.control.disabled} onClick={folder.control.onFolder}>
          <Folder aria-hidden />
          {folder.waiting ? <Unknown className="w-20" />
            : <><span className="truncate">{folder.where?.folder ?? folder.where?.device ?? translateSessionMessage('groupAgent.chooseFolder')}</span>
              {folder.where?.folder && <span className="gg-phone-target-device truncate">{folder.where.device}</span>}</>}
        </ButtonPrimitive>
      </CreationSetting>
      <CreationSetting field="harness" missing={missingEngine}>
        {hasTarget && <ButtonPrimitive data-testid="phone-task-target-harness" aria-haspopup="dialog"
          disabled={targetBusy || phone || !options} onClick={() => openAgentSheet.current?.('harness')}>
          <PhoneAgentsGlyph />
          <span className="truncate">{engine?.name ?? (phone ? tFlow('phoneAgent') : '—')}</span>
        </ButtonPrimitive>}
      </CreationSetting>
      <CreationSetting field="model" missing={!hasTarget || missingModel}>
        {hasTarget && <ButtonPrimitive data-testid="phone-task-target-model" aria-haspopup="dialog"
          disabled={targetBusy} onClick={() => openAgentSheet.current?.()}>
          <Sparkles aria-hidden />
          {readingModelDefault ? <Unknown className="w-16" />
            : <span className="truncate">{selectedModelName(models, selection) ?? t('agentWatch.create.modelDefault')}</span>}
        </ButtonPrimitive>}
      </CreationSetting>
      <CreationSetting field="expert">
        {draftKey && <PhoneExpertPicker key={draftKey} choice={expert} onPick={(next, prompt) => {
          pickExpert(draftKey, next)
          if (prompt) composer.setText([composer.getState().text, prompt].filter(Boolean).join('\n'))
        }} disabled={targetBusy} clearDisabled={creating || (!!installed && submittedAttempt?.expertId === installed.id)} />}
      </CreationSetting>
      <CreationRoleSetting />
      <CreationSetting field="access">
        <ButtonPrimitive data-testid="phone-task-target-permission" aria-haspopup="dialog"
          disabled={targetBusy || !hasTarget || !canSetPermission} onClick={() => openAgentSheet.current?.('permission')}>
          <Shield aria-hidden />
          <span className={selection.permissionMode === 'full-access' ? 'full-access truncate' : 'truncate'}>
            {selection.permissionMode ? t(`agentWatch.create.permission.${selection.permissionMode}.name`) : t('agentWatch.create.modelDefault')}
          </span>
        </ButtonPrimitive>
      </CreationSetting>
    </div>
  </>
  const creationControls = target(targetBusy, {
      options, selection, models, modelsState, openSheet: openAgentSheet,
      onOpenModels: refreshModelList,
      onChange: (next, modelPicked) => {
        modelTouched.current = next.harness === selection.harness && (modelTouched.current || modelPicked === true)
        setChosen(next.model !== selection.model || next.harness !== selection.harness
          ? { ...next, fastMode: false } : next)
      },
    })
  return (
    <AgentWatchScreen title={translateSessionMessage('session.newTask')} subtitle={subtitle} actions={actions}
      onBack={onBack} testId="agent-watch-create-page" phoneHeaderRow bodyFill>
      <AssistantRuntimeProvider runtime={runtime}>
        <AgentCreationBody testId="agent-watch-create-thread" identity={identity.editor}
          draftKey={draftKey ?? ''} controls={controls}>
          {overlay}
          <ComposerExtrasProvider phoneTray={{ ...phoneTray, controls: creationControls }} editorApiRef={editorApi} replaceAttachment={replaceAttachment} composer={VoiceChatComposer} beforeSubmit={beforeSubmit} longPasteAsFile={!device || agentOpensFiles(device) !== 'none'}
            placeholder={t('agentWatch.create.placeholder')} extras={null}>
            <ThreadComposer autoFocus={false} submitOnEnter={false} onEmptySubmit={submitEmpty} sendDisabled={creating || folder.pickerOpen || (!canSubmit && !canAskForFolder)} />
          </ComposerExtrasProvider>
        </AgentCreationBody>
      </AssistantRuntimeProvider>
    </AgentWatchScreen>
  )
})

/** Nothing to start in: no computer online, and no phone agent on this device, or where to set one up. */
function NoPlaceNotice({ group, phoneAgents }: { group: boolean; phoneAgents: boolean }) {
  const { t } = useTranslation('mobileTaskFlow')
  const onPhone = phoneAgents && platform.capabilities.phoneAgentHost
  const cloud = useCloudComputerEntry()
  return <>
    <p className="gg-aw-create-blocker" role="status" data-testid="phone-task-folder-missing">{t(group ? 'noGroupComputer' : onPhone ? 'noOnlineComputer' : 'connectComputer')}</p>
    {cloud && (
      <Button variant="secondary" size="lg" data-testid="phone-task-cloud-computer" onClick={openCloudComputerOnPhone}>{[cloud.label, cloud.hint].filter(Boolean).join(' · ')}</Button>
    )}
    {!group && <PhoneHostSetupEntry />}
  </>
}

/** A send waits for this phone to be ready, or it could not be turned on. */
function PhoneStartNotice({ error, words }: { error: string | null; words: string }) {
  return error
    ? <p className="gg-aw-action-error" role="alert" data-testid="phone-agent-starting">{error}</p>
    : <p className="gg-aw-create-blocker" role="status" data-testid="phone-agent-starting">{words}</p>
}

/** What a box holds, to tell whether it changed: the expert, the words, and each file itself (an edited picture keeps its id). */
const written = (box: { text: string; attachments: readonly { id: string; file?: File }[] }, expertId?: string) => [expertId, box.text, ...box.attachments.map((entry) => entry.file ?? entry.id)]
const unchanged = (was: readonly unknown[], now: readonly unknown[]) => was.length === now.length && was.every((part, i) => part === now[i])

/** A place in words: 「computer · folder」 (the folder with its telling parent when names collide); none chosen = null. */
function placeLabel(where: { device: string; folder: string | null } | null): string | null {
  return where && [where.device, where.folder].filter(Boolean).join(' · ')
}
