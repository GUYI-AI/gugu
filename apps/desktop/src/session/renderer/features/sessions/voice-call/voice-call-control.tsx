import { revealSessionpage } from '@/hooks/useSessionpageReveal'
import { useConfirm } from '@renderer/lib/modal/modal-surface'
import { showOnScreen } from '@renderer/app/screen-layout-actions'
import { openSessionInSessionWhenReady } from '../open-session-in-session'
import { sessionAgentBindings } from '../stores/session-agent-bindings'
import { sessionRegistry } from '../stores/session-registry'
import { retainAcpChatStore } from '../acp/acp-chat-resource-manager'
import { trackCallSurface } from './call-transition'
import { windowCall, type WindowCall } from './window-call'
import { replica, useReplica, valueOf } from '@/lib/replica'
import { cancelSessionTurn, changeSessionQueue, machineRpc } from '@/lib/sessionpageRpc'
import { messageForUser } from '@/lib/userFacingError'
import { useShellIdentity } from '@/lib/shellIdentity'
import { readLifeVia, readSessionLife, startSessionLife, watchLife } from '../stores/session-life-views'
import { phoneLifeRoute } from '@/components/session-watch/useSessionLifeView'
import { prepareCallSession, type CallSessionFailure } from './prepare-call-session'
import { App } from '@capacitor/app'
import { createPortal } from 'react-dom'
import { Phone } from '@/lib/icons'
import { Hint } from '@/components/ui/Tooltip'
import type { VoiceCallEnd, VoiceCallOffer } from '../../../../../../shared/agent-voice-call'
import { VoiceCallToolbar } from './voice-call-toolbar'
import { useVoiceCallSlot } from './voice-call-slot'
import { useSessionMessages, type SessionTranslate } from '@renderer/localization/use-session-messages'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { reaction } from 'mobx'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type RefObject } from 'react'
import { IconButton } from '@/components/ui/IconButton'
import { Button } from '@/components/ui/Button'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import type { AcpChatStore } from '../acp/acp-chat-store'
import { sendThroughCustody } from '../acp/queue-native-input'
import { AgentVoiceCall, type CallDoing } from './voice-call'
import { createWaitPhrasePicker } from './wait-phrases'
import { pickCallGreeting } from './call-greeting'
import { readCallDefaults, saveCallDefaults, readCallSettings, type CallMode } from './call-settings'
import { desktopVoiceCallTransport, deviceVoiceCallTransport } from './voice-call-transport'
import { microphoneDeniedNotice } from '@/lib/voice/use-voice-input'
import { platform } from '@/platform'
import { i18n } from '@/i18n'
import { notify, dismissNotice, type NoticeSpec } from '@/lib/notices'
import { billingLinksAvailable } from '@/lib/appLinks'
import { creditExhaustionPrompt } from '@/lib/billing/creditExhaustion'
import { openMembershipPage } from '../session-config/use-composer-model-options'
import { appState } from '@renderer/lib/stores/app-state-ref';

const voiceCallAvailability = replica({
  name: 'agentVoiceCallAvailability',
  scope: 'account',
  networkMode: 'always',
  read: async (_account, deviceId: string | null): Promise<VoiceCallOffer> => {
    const transport = deviceId ? deviceVoiceCallTransport(deviceId) : desktopVoiceCallTransport
    const offer = await transport.request<VoiceCallOffer | boolean>({ type: 'available' })
    // A computer on an older version answers without a reason: calls are not offered from it.
    return typeof offer === 'object' ? offer : { available: false, reason: 'model_unavailable' }
  },
})

const realtimeAvailability = replica({
  name: 'realtimeAgentVoiceCallAvailability',
  scope: 'account',
  networkMode: 'always',
  read: async (_account, deviceId: string | null) => {
    const transport = deviceId ? deviceVoiceCallTransport(deviceId) : desktopVoiceCallTransport
    return await transport.realtime!({ type: 'available' }) === true
  },
})

type CallError = 'mic' | 'connect' | 'realtimeFailed' | VoiceCallEnd | 'transcribe' | 'playback' | 'send' | CallSessionFailure

export function VoiceCallControl({ store, eligible, reachable, anchor }: { store: AcpChatStore; eligible: boolean; reachable: boolean; anchor: HTMLElement }) {
  return <VoiceCallEntry key={store.runtimeSessionId} eligible={eligible} reachable={reachable} sessionId={store.runtimeSessionId}
    deviceId={null} panel={anchor.closest<HTMLElement>('[data-session-chat-surface]')} store={store}
    send={(transcript, id) => sendThroughCustody(store, transcript, [], [], false, undefined, id)} />
}

/** The person left the conversation or the app, which ends a phone call: they hear nothing of it, so it is said. */
function cutCall(call: RefObject<AgentVoiceCall | null>) {
  if (!call.current) return
  call.current.close()
  notify({ key: 'voice-call', tier: 'info', title: translateSessionMessage('voice.call.ended') })
}

function useMobileCallLifecycle(call: RefObject<AgentVoiceCall | null>, setAppActive: (active: boolean) => void) {
  useEffect(() => {
    if (platform.kind !== 'capacitor') return
    const onVisibility = () => { if (document.hidden) cutCall(call) }
    document.addEventListener('visibilitychange', onVisibility)
    // iOS briefly becomes inactive for the microphone permission dialog; only cut the call on backgrounding.
    let watching = true
    const pause = App.addListener('pause', () => {
      if (!watching) return
      cutCall(call)
      setAppActive(false)
    })
    const resume = App.addListener('resume', () => { if (watching) setAppActive(true) })
    for (const subscription of [pause, resume]) void subscription.catch(() => {})
    return () => {
      watching = false
      document.removeEventListener('visibilitychange', onVisibility)
      for (const subscription of [pause, resume]) void subscription.then(handle => handle.remove()).catch(() => {})
    }
  }, [call, setAppActive])
}

function desktopIdle(store: AcpChatStore): boolean {
  const state = store.session?.sessionState.current()
  return !!state && !state.activeTurnId && !state.isGenerating && !state.pendingPermissions.length && !store.affordances.isWorking
}

function retainVoiceCallStore(windowOwned: boolean, store?: AcpChatStore) {
  return windowOwned && store ? retainAcpChatStore(store) : undefined
}

type VoiceCallEntryProps = {
  mobileOwnerId?: string
  sessionId: string
  /** The entry belongs on this surface. */
  eligible: boolean
  /** The session's computer takes calls from here: this very computer, or (on a phone) one that answers. */
  reachable: boolean
  deviceId: string | null
  agentId?: string | null
  agentName?: string
  panel?: HTMLElement | null
  panelRef?: RefObject<HTMLElement | null>
  send: (text: string, id: string) => Promise<unknown>
  store?: AcpChatStore
  turns?: readonly TranscriptTurn[]
  mobileState?: { idle: boolean; activeTurnId?: string | null; waiting: boolean; queued: readonly { id: string; clientMessageId?: string | null }[] }
}

export function VoiceCallEntry(props: VoiceCallEntryProps) {
  const identity = useShellIdentity()
  const account = props.deviceId ? props.mobileOwnerId : identity?.ownerId
  if (!account) return null
  return <AccountVoiceCallEntry key={account} {...props} account={account} callerName={identity?.ownerName} />
}

function supportsVoiceCapture() {
  return typeof globalThis.navigator?.mediaDevices?.getUserMedia === 'function' && typeof globalThis.AudioWorkletNode === 'function'
}

/** The button shows where the voice service is open; a live call keeps its bar and hang-up, and an ended one its error. */
function entryShown(serviceOpen: boolean, held: { desktopCall: WindowCall | null; mobileCall: boolean; error: object | null }) {
  return serviceOpen || held.desktopCall !== null || held.mobileCall || held.error !== null
}

/** Why a call cannot start now, in the words the conversation and dictation already use. */
function refusalNotice(reason: string | null, translate: SessionTranslate): Pick<NoticeSpec, 'title' | 'description' | 'action'> {
  if (reason === 'credits_exhausted') {
    const { text, action } = creditExhaustionPrompt(translate)
    return { title: text, action }
  }
  if (reason === 'membership_required') return { description: () => translate('composer.platformModelUpgradeTitle'),
    action: billingLinksAvailable() ? { label: () => translate('chat.membershipJoin'), onClick: openMembershipPage } : undefined }
  return reason === 'forbidden' ? { description: () => translate('voice.call.accountRefused') } : {}
}

/** What the session's computer says it offers. A phone asks that computer, so not while it is offline; this one answers for itself. */
function useVoiceService(deviceId: string | null, shown: boolean, reachable: boolean) {
  const args: [string | null] | null = shown ? [deviceId] : null
  const asked = { read: reachable || !deviceId }
  const offer = valueOf(useReplica(voiceCallAvailability, args, asked))
  const realtime = useReplica(realtimeAvailability, args, asked)
  return { open: realtime.state !== 'unknown' && offer !== undefined && (offer.available || offer.reason !== 'model_unavailable'),
    refusedBefore: offer?.available === false,
    canUseRealtime: valueOf(realtime) === true }
}

function refuseCall(notice: Pick<NoticeSpec, 'title' | 'description' | 'action'>, translate: SessionTranslate) {
  notify({ key: 'voice-call', ongoing: true, tier: 'error', title: () => translate('voice.call.refused'), ...notice })
}

/** What this device already knows against a call, without opening the microphone. */
async function microphoneRefusal(translate: SessionTranslate): Promise<Pick<NoticeSpec, 'title' | 'description' | 'action'> | null> {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices()
    if (!devices.some(device => device.kind === 'audioinput')) return { description: () => translate('voice.call.mic') }
  } catch { /* Starting the call says it. */ }
  return null
}

/**
 * Every press asks again whether a call can start: credit or the plan may have changed since the last one. The call
 * bar shows at once, waiting for the answer, and its hang-up takes the press back; after a refusal the answer comes
 * first, so the reason shows without the bar. Resolves true when the call is to start.
 */
function useCallPress(deviceId: string | null, canCall: boolean, reachable: boolean, refusedBefore: boolean) {
  const { translate } = useSessionMessages()
  const [asking, setAsking] = useState<'bar' | 'silent' | null>(null)
  const turn = useRef(0)
  const leave = useCallback(() => {
    turn.current++
    setAsking(null)
  }, [])
  // Leaving the conversation drops the question.
  useEffect(() => canCall ? leave : undefined, [canCall, leave])
  const press = async () => {
    dismissNotice('voice-call')
    if (!reachable) {
      refuseCall({ description: () => deviceId ? i18n.t('connection.deviceOffline', { ns: 'common' }) : translate('voice.call.otherComputer') }, translate)
      return false
    }
    const mine = ++turn.current
    const refuse = (notice: Parameters<typeof refuseCall>[0]) => { leave(); refuseCall(notice, translate); return false }
    setAsking('silent')
    const microphone = await microphoneRefusal(translate)
    if (mine !== turn.current) return false
    if (microphone) return refuse(microphone)
    if (!refusedBefore) setAsking('bar')
    const answer = await voiceCallAvailability.reread(deviceId).catch(() => null)
    if (mine !== turn.current) return false
    if (!answer) return refuse({ description: () => translate('integrations.errorNetwork') })
    if (!answer.available) return refuse(refusalNotice(answer.reason, translate))
    setAsking(null)
    return true
  }
  // The bar of a press still waiting for its answer.
  const waitingBar = asking !== 'bar' ? null : {
    connecting: true, muted: false, level: 0, doing: 'listening' as const, startedAt: null, activeDual: false,
    onMute: () => {}, onEnd: leave,
  }
  return { asking: asking !== null, waitingBar, press, leave }
}

function AccountVoiceCallEntry({ account, callerName, sessionId, eligible, reachable, deviceId, agentId, agentName, panel, panelRef, send, store, turns, mobileState }: VoiceCallEntryProps & { account: string; callerName?: string | null }) {
  const { translate } = useSessionMessages()
  const confirm = useConfirm()
  const call = useRef<AgentVoiceCall | null>(null)
  const sendRef = useRef(send)
  sendRef.current = send
  const mobileRef = useRef(mobileState)
  mobileRef.current = mobileState
  const transport = useMemo(() => {
    if (platform.kind === 'capacitor' && deviceId) return deviceVoiceCallTransport(deviceId)
    if (platform.kind === 'electron' && !deviceId) return desktopVoiceCallTransport
    return null
  }, [deviceId])
  const windowOwned = platform.kind === 'electron' && Boolean(store)
  const activeWindowCall = useSyncExternalStore(windowCall.subscribe, windowCall.get)
  const [appActive, setAppActive] = useState(true)
  const shown = eligible && transport !== null && appActive && supportsVoiceCapture()
  const canCall = shown && reachable
  const { open, refusedBefore, canUseRealtime } = useVoiceService(deviceId, shown, reachable)
  const { asking, waitingBar, press } = useCallPress(deviceId, canCall, reachable, refusedBefore)
  // The answer to a press comes renders later: it starts the call with what is current then.
  const startRef = useRef<(mode: CallMode) => void>(() => {})
  const slot = useVoiceCallSlot(sessionId)
  const [activeDual, setActiveDual] = useState(false)
  const [phase, setPhase] = useState<'idle' | 'connecting' | 'active'>('idle')
  const [muted, setMuted] = useState(false)
  const [level, setLevel] = useState(0)
  const [doing, setDoing] = useState<CallDoing>('listening')
  const [startedAt, setStartedAt] = useState<number | null>(null)
  const [error, setError] = useState<{ kind: CallError; detail?: string } | null>(null)

  useMobileCallLifecycle(call, setAppActive)

  useEffect(() => {
    if (windowOwned || !canCall) return
    const stop = store && reaction(() => [store.transcriptRevision, desktopIdle(store)], () => {
      const state = store.chatState.transcript.state
      call.current?.observeTranscript(state.committedTurns, state.activeTurnSnapshot ?? undefined, desktopIdle(store))
    })
    return () => {
      stop?.()
      cutCall(call)
    }
  }, [windowOwned, canCall, sessionId, store, transport])

  const mobileIdle = mobileState?.idle && !mobileState.waiting
  useEffect(() => {
    if (!turns) return
    call.current?.observeMobileTimeline(turns, mobileIdle)
  }, [turns, mobileIdle])

  const portalTarget = panel ?? panelRef?.current
  useEffect(() => {
    if (!windowOwned || !eligible || !portalTarget) return
    return windowCall.showEntry(sessionId)
  }, [windowOwned, eligible, sessionId, portalTarget])

  const desktopCall = windowOwned && eligible && activeWindowCall?.sessionId === sessionId ? activeWindowCall : null
  const mobileCall = !windowOwned && phase !== 'idle'
  if (!shown || !transport || !entryShown(open, { desktopCall, mobileCall, error })) return null

  const start = (mode: CallMode) => {
    const dual = canUseRealtime && mode === 'dual'
    const existing = windowOwned ? windowCall.get() : null
    if (existing) {
      if (existing.sessionId === sessionId) return
      confirm({
        title: translate('voice.call.switchConfirm', { name: existing.agentName }),
        confirmLabel: translate('voice.call.switchAction'),
        variant: 'destructive',
        onSuccess: () => {
          if (windowCall.get()?.close !== existing.close) return
          existing.close()
          start(mode)
        },
      })
      return
    }
    if (call.current) return
    setError(null)
    setMuted(false)
    setLevel(0)
    setPhase('connecting')
    setDoing('listening')
    setStartedAt(null)
    const callSettings = readCallSettings()
    // A realtime session takes its voice when it opens; an ordinary call reads the settings as it speaks.
    const openingPreferences = readCallDefaults(account).preferences
    setActiveDual(dual)
    let lease: (() => void) | undefined
    let observe: (() => void) | undefined
    let owner: WindowCall | undefined
    try {
      lease = retainVoiceCallStore(windowOwned, store)
      const instance = new AgentVoiceCall({
        sessionId,
        transport,
        greeting: () => pickCallGreeting(translate, callerName),
        greetOnConnect: callSettings.greetOnConnect,
        realtimeInstructions: dual ? callSettings.prompt : undefined,
        preferences: dual ? () => openingPreferences : () => readCallDefaults(account).preferences,
        singleVoicePrompt: dual ? undefined : () => readCallSettings().singlePrompt,
        prepare: signal => {
          if (deviceId) {
            const route = phoneLifeRoute(deviceId, false, false)
            const release = watchLife(route, sessionId)
            return prepareCallSession(() => readLifeVia(route, sessionId), () => machineRpc(deviceId).sessions.lifeStart(sessionId), signal)
              .finally(release)
          }
          return prepareCallSession(() => readSessionLife(sessionId), () => startSessionLife(sessionId), signal)
        },
        send: (transcript, id) => sendRef.current(transcript, id),
        realtime: dual ? {
          acknowledgement: createWaitPhrasePicker(translate),
          needsPermission: turnId => {
            if (!store) return mobileRef.current?.activeTurnId === turnId && mobileRef.current.waiting
            const state = store.session?.sessionState.current()
            return state?.activeTurnId === turnId && state.pendingPermissions.length > 0
          },
          cancel: async (id, turnId) => {
            if (!store && deviceId && turnId && mobileRef.current?.activeTurnId === turnId) {
              const result = await cancelSessionTurn(deviceId, sessionId, turnId)
              if (result.alreadyEnded) return { message: translate('voice.call.task.alreadyEnded') }
              return { message: result.cancelled ? translate('voice.call.task.cancelRequested') : translate('voice.call.task.cancelFailed') }
            }
            if (!store && deviceId) {
              const queued = mobileRef.current?.queued.find(item => item.clientMessageId === id)
              if (!queued) return { message: translate('voice.call.task.notFound') }
              await changeSessionQueue(deviceId, sessionId, { kind: 'delete', id: queued.id })
              return { message: translate('voice.call.task.queueCancelled'), removed: true }
            }
            const session = store?.session
            if (!session) return { message: translate('voice.call.task.offline') }
            const state = session.sessionState.current()
            if (turnId && state.activeTurnId === turnId) {
              const result = await session.cancelTurn(turnId)
              if (result.success && result.data?.alreadyEnded) return { message: translate('voice.call.task.alreadyEnded') }
              return { message: result.success ? translate('voice.call.task.cancelRequested') : translate('voice.call.task.cancelFailed') }
            }
            const queued = state.queuedPrompts.find(prompt => prompt.clientMessageId === id)
            if (queued) {
              const result = await session.deleteQueuedPrompt(queued.id)
              return { message: result.success ? translate('voice.call.task.queueCancelled') : translate('voice.call.task.queueCancelFailed'), removed: result.success }
            }
            return { message: translate('voice.call.task.notFound') }
          },
        } : undefined,
        error: (kind, detail) => {
          if (kind === 'micDenied') refuseCall(microphoneDeniedNotice, translate)
          else setError({ kind, detail: detail ? messageForUser(new Error(detail)) : undefined })
        },
        activity: (level, doing) => {
          if (owner) windowCall.update(owner, { level, doing })
          else { setLevel(level); setDoing(doing) }
        },
        closed: () => {
          observe?.()
          lease?.()
          if (owner) windowCall.finish(owner)
          call.current = null
          setPhase('idle')
        },
      })
      call.current = instance
      if (turns) instance.observeMobileTimeline(turns, mobileIdle)
      if (store) {
        const syncTranscript = () => {
          const state = store.chatState.transcript.state
          instance.observeTranscript(state.committedTurns, state.activeTurnSnapshot ?? undefined, desktopIdle(store))
        }
        if (windowOwned) {
          const session = sessionRegistry.get(store.sessionId)?.sessions.get(store.sessionId)?.data
          const agentId = sessionAgentBindings.bindingFor(store.sessionId)?.agentUserId ?? null
          const close = () => instance.close()
          const entry: WindowCall = {
            sessionId, agentId, agentName: session?.title || translate('voice.call.start'), close, startedAt: null,
            returnToSession: () => {
              const target = { sessionId: store.sessionId, projectId: store.projectId }
              revealSessionpage()
              appState.history.step(() => showOnScreen({ kind: 'session', ...target }))
              openSessionInSessionWhenReady(target)
            },
            controls: {
              connecting: true, muted: false, level: 0, doing: 'listening', activeDual: dual,
              onEnd: close,
              onMute: () => {
                const muted = !windowCall.get()?.controls.muted
                instance.mute(muted)
                windowCall.update(entry, { muted, level: 0 })
              },
            },
          }
          owner = entry
          if (!windowCall.start(entry)) { close(); return }
          observe = reaction(() => [store.transcriptRevision, desktopIdle(store)], syncTranscript)
        }
        syncTranscript()
      }
      void instance.start().then(() => {
        if (call.current !== instance) return
        if (owner) windowCall.update(owner, { connecting: false }, Date.now())
        else { setPhase('active'); setStartedAt(Date.now()) }
      })
    } catch {
      if (call.current) call.current.close()
      else lease?.()
      setError({ kind: 'mic' })
      setPhase('idle')
    }
  }

  startRef.current = start

  const dial = async (chosen?: CallMode) => {
    setError(null)
    if (!await press()) return
    if (chosen) saveCallDefaults(account, { mode: chosen })
    startRef.current(chosen ?? readCallDefaults(account).mode ?? 'single')
  }

  // The bar this entry draws itself: a phone's call, or a press still waiting for its answer.
  const ownBar = mobileCall ? {
    agentId, agentName, muted, level, doing, startedAt, activeDual, connecting: phase === 'connecting',
    onMute: () => { call.current?.mute(!muted); setMuted(!muted); setLevel(0) },
    onEnd: () => call.current?.close(),
  } : waitingBar

  return <>
    <CallButton slot={open && !desktopCall && !ownBar ? slot : null} phone={deviceId !== null} disabled={asking} onClick={() => void dial()} />
    <CallSurface {...{ portalTarget, desktopCall, ownBar, error }} settings={{ account, canUseRealtime }}
      phone={deviceId !== null} dismiss={() => setError(null)} retrySingle={() => void dial('single')} />
  </>
}

/** The bar of a live call over the top of its conversation, and what ended it. */
function CallSurface({ portalTarget, phone, desktopCall, ownBar, settings, error, dismiss, retrySingle }: {
  portalTarget?: HTMLElement | null
  phone: boolean
  desktopCall: WindowCall | null
  ownBar: Omit<ComponentProps<typeof VoiceCallToolbar>, 'settings'> | null
  settings: ComponentProps<typeof VoiceCallToolbar>['settings']
  error: { kind: CallError; detail?: string } | null
  dismiss: () => void
  retrySingle: () => void
}) {
  if (!portalTarget || !(desktopCall || ownBar || error)) return null
  return createPortal(
    <div className={`pointer-events-none absolute inset-x-2 ${phone ? 'top-2' : 'top-14'} z-[var(--z-float)] flex flex-col items-center gap-2`}>
      {desktopCall && <div ref={trackCallSurface} className="pointer-events-auto max-w-full"><VoiceCallToolbar {...desktopCall.controls} settings={settings} agentId={desktopCall.agentId} agentName={desktopCall.agentName} startedAt={desktopCall.startedAt} /></div>}
      {ownBar && <div className="pointer-events-auto max-w-full"><VoiceCallToolbar {...ownBar} settings={settings} /></div>}
      {error && <CallErrorNote {...{ error, retrySingle, dismiss }} />}
    </div>, portalTarget)
}

/** The entry in the conversation's header; `slot` is null while there is nothing to start. */
function CallButton({ slot, phone, disabled, onClick }: { slot?: HTMLElement | null; phone: boolean; disabled: boolean; onClick: () => void }) {
  const { translate } = useSessionMessages()
  const label = translate('voice.call.start')
  return slot && createPortal(<Hint label={label} side="bottom"><IconButton aria-label={label} disabled={disabled} onClick={onClick} data-voice-call-entry=""
    data-phone-header-round={phone ? '' : undefined}><Phone /></IconButton></Hint>, slot)
}

function CallErrorNote({ error, retrySingle, dismiss }: { error: { kind: CallError; detail?: string }; retrySingle: () => void; dismiss: () => void }) {
  const { translate } = useSessionMessages()
  return <div role="alert" className="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1 rounded-2xl border border-[var(--border)] bg-[var(--card)] px-3 py-1 text-xs shadow-sm">
    <span>{translate(`voice.call.${error.kind}`)} {error.detail}</span>
    {error.kind === 'realtimeFailed' && <Button type="button" size="sm" variant="ghost" onClick={retrySingle}>
      {translate('voice.call.retrySingle')}
    </Button>}
    <Button type="button" size="sm" variant="ghost" aria-label={translate('voice.call.dismiss')} onClick={dismiss}>×</Button>
  </div>
}
