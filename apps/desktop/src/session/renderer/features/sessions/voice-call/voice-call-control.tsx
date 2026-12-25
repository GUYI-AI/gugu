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
import { readSessionLife, startSessionLife } from '../stores/session-life-views'
import { prepareCallSession, type CallSessionFailure } from './prepare-call-session'
import { App } from '@capacitor/app'
import { createPortal } from 'react-dom'
import { SoundWave } from '@/lib/icons'
import { Hint } from '@/components/ui/Tooltip'
import type { VoiceCallOffer, VoiceCallPreferences } from '../../../../../../shared/agent-voice-call'
import { CallModeOptions, VoiceCallToolbar } from './voice-call-toolbar'
import { useSessionMessages, type SessionTranslate } from '@renderer/localization/use-session-messages'
import { reaction } from 'mobx'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import { PhoneComposerControl } from '@/mobile/composer/PhoneComposerControls'
import { Button } from '@/components/ui/Button'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import type { AcpChatStore } from '../acp/acp-chat-store'
import { sendThroughCustody } from '../acp/queue-native-input'
import { AgentVoiceCall } from './voice-call'
import { createWaitPhrasePicker } from './wait-phrases'
import { pickCallGreeting } from './call-greeting'
import { Dialog, DialogContent, DialogContentArea, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@renderer/lib/ui/dialog'
import { readCallDefaults, saveCallDefaults, readCallSettings } from './call-settings'
import { desktopVoiceCallTransport, deviceVoiceCallTransport } from './voice-call-transport'
import { microphoneDeniedNotice } from '@/lib/voice/use-voice-input'
import { platform } from '@/platform'
import { i18n } from '@/i18n'
import { notify, dismissNotice, type NoticeSpec } from '@/lib/notices'
import { billingLinksAvailable } from '@/lib/appLinks'
import { creditExhaustionPrompt } from '@/lib/billing/creditExhaustion'
import { openMembershipPage } from '../session-config/use-composer-model-options'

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

type CallError = 'mic' | 'connect' | 'realtimeFailed' | 'idleLimit' | 'durationLimit' | 'transcribe' | 'playback' | 'send' | CallSessionFailure

export function VoiceCallControl({ store, eligible, reachable, anchor }: { store: AcpChatStore; eligible: boolean; reachable: boolean; anchor: HTMLElement }) {
  return <VoiceCallEntry key={store.runtimeSessionId} eligible={eligible} reachable={reachable} sessionId={store.runtimeSessionId}
    deviceId={null} panel={anchor.closest<HTMLElement>('[data-session-chat-surface]')} store={store}
    send={(transcript, id) => sendThroughCustody(store, transcript, [], [], false, undefined, id)} />
}

function useMobileCallLifecycle(call: RefObject<AgentVoiceCall | null>, setAppActive: (active: boolean) => void) {
  useEffect(() => {
    if (platform.kind !== 'capacitor') return
    const onVisibility = () => { if (document.hidden) call.current?.close() }
    document.addEventListener('visibilitychange', onVisibility)
    // iOS briefly becomes inactive for the microphone permission dialog; only cut the call on backgrounding.
    let watching = true
    const pause = App.addListener('pause', () => {
      if (!watching) return
      call.current?.close()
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

function useCallDefaults(account: string) {
  const [settings, showSettings] = useState(() => readCallDefaults(account))
  const setPreferredMode = (mode: 'single' | 'dual') => {
    showSettings(saveCallDefaults(account, { mode }))
  }
  const setPreferences = (preferences: VoiceCallPreferences) => {
    showSettings(saveCallDefaults(account, { preferences }))
  }
  return { settings, setPreferredMode, setPreferences, showSettings }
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
  return reason === 'forbidden' ? { description: () => translate('voice.call.personalIdentity') } : {}
}

/** What the session's computer says it offers. A phone asks that computer, so not while it is offline; this one answers for itself. */
function useVoiceService(deviceId: string | null, shown: boolean, reachable: boolean) {
  const args: [string | null] | null = shown ? [deviceId] : null
  const asked = { read: reachable || !deviceId }
  const offer = valueOf(useReplica(voiceCallAvailability, args, asked))
  const realtime = useReplica(realtimeAvailability, args, asked)
  return { open: realtime.state !== 'unknown' && offer !== undefined && (offer.available || offer.reason !== 'model_unavailable'),
    canUseRealtime: valueOf(realtime) === true }
}

function refuseCall(notice: Pick<NoticeSpec, 'title' | 'description' | 'action'>, translate: SessionTranslate) {
  notify({ key: 'voice-call', ongoing: true, tier: 'error', title: () => translate('voice.call.refused'), ...notice })
}

/** Every press asks again, and says why when a call cannot start: credit or the plan may have changed since the last one. */
function useCallPress(deviceId: string | null, canCall: boolean, reachable: boolean) {
  const { translate } = useSessionMessages()
  const [asking, setAsking] = useState(false)
  const here = useRef(canCall)
  useEffect(() => {
    here.current = canCall
    return () => { here.current = false }
  }, [canCall])
  const press = async (start: () => void) => {
    if (asking) return
    dismissNotice('voice-call')
    if (!reachable) {
      refuseCall({ description: () => deviceId ? i18n.t('connection.deviceOffline', { ns: 'common' }) : translate('voice.call.otherComputer') }, translate)
      return
    }
    setAsking(true)
    try {
      const answer = await voiceCallAvailability.reread(deviceId)
      // The person may have left this conversation meanwhile.
      if (!here.current) return
      if (answer.available) start()
      else refuseCall(refusalNotice(answer.reason, translate), translate)
    } catch {
      if (here.current) refuseCall({ description: () => translate('integrations.errorNetwork') }, translate)
    } finally { setAsking(false) }
  }
  return { asking, press }
}

function AccountVoiceCallEntry({ account, callerName, sessionId, eligible, reachable, deviceId, agentId, agentName, panel, panelRef, send, store, turns, mobileState }: VoiceCallEntryProps & { account: string; callerName?: string | null }) {
  const { translate } = useSessionMessages()
  const confirm = useConfirm()
  const { settings, setPreferredMode, setPreferences, showSettings } = useCallDefaults(account)
  const { mode: preferredMode, preferences } = settings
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
  const { open, canUseRealtime } = useVoiceService(deviceId, shown, reachable)
  const { asking, press } = useCallPress(deviceId, canCall, reachable)
  const [notice, setNotice] = useState<NoticeState>(null)
  const [activeDual, setActiveDual] = useState(false)
  const [phase, setPhase] = useState<'idle' | 'connecting' | 'active'>('idle')
  const [muted, setMuted] = useState(false)
  const [level, setLevel] = useState(0)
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
      call.current?.close()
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

  const start = (mode: 'dual' | 'single') => {
    const defaults = readCallDefaults(account)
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
    const preferences = defaults.preferences
    showSettings(defaults)
    const callSettings = readCallSettings()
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
        singleVoicePrompt: dual ? undefined : callSettings.singlePrompt,
        prepare: signal => {
          if (deviceId) {
            const sessions = machineRpc(deviceId).sessions
            return prepareCallSession(() => sessions.lifeView(sessionId), () => sessions.lifeStart(sessionId), signal)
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
        activity: level => { if (owner) windowCall.update(owner, { level }); else setLevel(level) },
        closed: () => {
          observe?.()
          lease?.()
          if (owner) windowCall.finish(owner)
          call.current = null
          setPhase('idle')
        },
      })
      instance.setPreferences(preferences)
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
              showOnScreen({ kind: 'session', ...target })
              openSessionInSessionWhenReady(target)
            },
            controls: {
              connecting: true, muted: false, level: 0, activeDual: dual, preferences,
              mode: canUseRealtime ? defaults.mode ?? undefined : undefined,
              onMode: mode => { setPreferredMode(mode); windowCall.update(entry, { mode }) },
              onEnd: close,
              onMute: () => {
                const muted = !windowCall.get()?.controls.muted
                instance.mute(muted)
                windowCall.update(entry, { muted, level: 0 })
              },
              onPreferences: value => {
                setPreferences(value)
                instance.setPreferences(value)
                windowCall.update(entry, { preferences: value })
              },
              onPreview: value => instance.preview(translate('voice.call.previewText'), value),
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
        else setPhase('active')
      })
    } catch {
      if (call.current) call.current.close()
      else lease?.()
      setError({ kind: 'mic' })
      setPhase('idle')
    }
  }

  const dial = (retrySingle = false) => {
    const defaults = readCallDefaults(account)
    if (!retrySingle && canUseRealtime && !defaults.mode) {
      setNotice({ choose: true, mode: null })
      return
    }
    const mode = retrySingle || !canUseRealtime ? 'single' : defaults.mode ?? 'single'
    if (defaults.noticeAccepted) start(mode)
    else setNotice({ choose: false, mode })
  }

  const label = translate('voice.call.start')
  return <>
    <CallNotice {...{ notice, setNotice, account, canUseRealtime, start }} />
    <VoiceCallEntryView {...{ label, desktopCall, mobileCall, portalTarget, deviceId, agentId, agentName, error,
      asking,
      start: () => { if (!desktopCall) void press(dial) },
      retrySingle: () => { void press(() => dial(true)) },
      dismiss: () => setError(null),
      phase, muted, level, preferences, activeDual, mode: canUseRealtime ? preferredMode ?? undefined : undefined, setPreferredMode,
      onMute: () => { call.current?.mute(!muted); setMuted(!muted); setLevel(0) },
      onEnd: () => call.current?.close(),
      onPreferences: (value: VoiceCallPreferences) => { setPreferences(value); call.current?.setPreferences(value) },
      onPreview: (value: VoiceCallPreferences) => call.current?.preview(translate('voice.call.previewText'), value) ?? false,
    }} />
  </>
}

type NoticeState = { choose: boolean; mode: 'single' | 'dual' | null } | null

function CallNotice({ notice, setNotice, account, canUseRealtime, start }: {
  notice: NoticeState
  setNotice: (notice: NoticeState) => void
  account: string
  canUseRealtime: boolean
  start: (mode: 'single' | 'dual') => void
}) {
  const { translate } = useSessionMessages()
  return (
    <Dialog open={notice !== null} onOpenChange={open => { if (!open) setNotice(null) }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{translate('voice.call.noticeTitle')}</DialogTitle></DialogHeader>
        <DialogContentArea>
          {notice?.choose && canUseRealtime && <>
            <CallModeOptions label={translate('voice.call.modeLabel')} mode={notice.mode}
              onMode={mode => setNotice({ choose: true, mode })} />
            <p className="text-xs text-[var(--text-secondary)]">{translate('voice.call.switchHint')}</p>
          </>}
          <DialogDescription>{translate('voice.call.noticeBody')}</DialogDescription>
        </DialogContentArea>
        <DialogFooter>
          <Button type="button" variant="primary" disabled={canUseRealtime && !notice?.mode} onClick={() => {
            if (!notice) return
            const mode = canUseRealtime ? notice.mode : 'single'
            if (!mode) return
            setNotice(null)
            saveCallDefaults(account, { noticeAccepted: true, ...(notice.choose && canUseRealtime ? { mode } : {}) })
            start(mode)
          }}>{translate('voice.call.noticeStart')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function VoiceCallEntryView({ label, asking, desktopCall, mobileCall, portalTarget, deviceId, agentId, agentName, start, retrySingle, dismiss, error,
  phase, muted, level, preferences, activeDual, mode, setPreferredMode, onMute, onEnd, onPreferences, onPreview }: {
  label: string
  asking: boolean
  desktopCall: WindowCall | null
  mobileCall: boolean
  portalTarget?: HTMLElement | null
  deviceId: string | null
  agentId?: string | null
  agentName?: string
  start: () => void
  retrySingle: () => void
  dismiss: () => void
  error: { kind: CallError; detail?: string } | null
  phase: string
  muted: boolean
  level: number
  preferences: VoiceCallPreferences
  activeDual: boolean
  mode?: 'single' | 'dual'
  setPreferredMode: (mode: 'single' | 'dual') => void
  onMute: () => void
  onEnd: () => void
  onPreferences: (value: VoiceCallPreferences) => void
  onPreview: (value: VoiceCallPreferences) => boolean
}) {
  const { translate } = useSessionMessages()
  return <>
    {deviceId ? <PhoneVoiceCallButton label={label} active={mobileCall} disabled={asking} onClick={start} /> :
      <Hint label={label} side="top"><Button type="button" size="icon" variant="ghost"
        aria-label={label} aria-pressed={Boolean(desktopCall)} disabled={asking} onClick={start}
        className="!size-[30px] !min-h-0 rounded-full" data-voice-call-entry>
        <SoundWave size={19} />
      </Button></Hint>}
    {portalTarget && (desktopCall || mobileCall || error) && createPortal(
      <div className={`pointer-events-none absolute inset-x-2 ${deviceId ? 'top-2' : 'top-14'} z-[var(--z-float)] flex flex-col items-center gap-2`}>
        {desktopCall && <div ref={trackCallSurface} className="pointer-events-auto max-w-full"><VoiceCallToolbar {...desktopCall.controls} agentId={desktopCall.agentId} agentName={desktopCall.agentName} /></div>}
        {mobileCall && <div className="pointer-events-auto max-w-full"><VoiceCallToolbar
          agentId={agentId} agentName={agentName} connecting={phase === 'connecting'} muted={muted} level={level} preferences={preferences} activeDual={activeDual}
          mode={mode} onMode={setPreferredMode}
          onMute={onMute} onEnd={onEnd} onPreferences={onPreferences} onPreview={onPreview}
        /></div>}
        {error && <div role="alert" className="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1 rounded-2xl border border-[var(--border)] bg-[var(--card)] px-3 py-1 text-xs shadow-sm">
          <span>{translate(`voice.call.${error.kind}`)} {error.detail}</span>
          {error.kind === 'realtimeFailed' && <Button type="button" size="sm" variant="ghost" onClick={retrySingle}>
            {translate('voice.call.retrySingle')}
          </Button>}
          <Button type="button" size="sm" variant="ghost" aria-label={translate('voice.call.dismiss')} onClick={dismiss}>×</Button>
        </div>}
      </div>, portalTarget)}
  </>
}

export function PhoneVoiceCallButton({ label, active, disabled, onClick }: { label: string; active: boolean; disabled?: boolean; onClick: () => void }) {
  if (active) return null
  return <PhoneComposerControl label={label} icon={<SoundWave />} testId="phone-voice-call" data-voice-call-entry="" disabled={disabled} onClick={onClick} />
}
