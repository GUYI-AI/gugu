import { replica, useReplica, valueOf } from '@/lib/replica'
import { machineRpc } from '@/lib/sessionpageRpc'
import { messageForUser } from '@/lib/userFacingError'
import { useShellIdentity } from '@/lib/shellIdentity'
import { readSessionLife, startSessionLife } from '../stores/session-life-views'
import { prepareCallSession, type CallSessionFailure } from './prepare-call-session'
import { App } from '@capacitor/app'
import { createPortal } from 'react-dom'
import { SoundWave } from '@/lib/icons'
import { Hint } from '@/components/ui/Tooltip'
import { realtimeVoiceChannel, type VoiceCallPreferences } from '../../../../../../shared/agent-voice-call'
import { VoiceCallToolbar } from './voice-call-toolbar'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { reaction } from 'mobx'
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { Button } from '@/components/ui/Button'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import type { AcpChatStore } from '../acp/acp-chat-store'
import { sendThroughCustody } from '../acp/queue-native-input'
import { AgentVoiceCall } from './voice-call'
import { createWaitPhrasePicker } from './wait-phrases'
import { pickCallGreeting } from './call-greeting'
import { desktopVoiceCallTransport, deviceVoiceCallTransport } from './voice-call-transport'
import { platform } from '@/platform'

const voiceCallAvailability = replica({
  name: 'agentVoiceCallAvailability',
  scope: 'account',
  networkMode: 'always',
  read: async (_account, deviceId: string | null) => {
    const transport = deviceId ? deviceVoiceCallTransport(deviceId) : desktopVoiceCallTransport
    return transport.request<boolean>({ type: 'available' })
  },
})

const realtimeAvailability = replica({
  name: 'realtimeAgentVoiceCallAvailability',
  scope: 'account',
  networkMode: 'always',
  read: async () => await window.electronAPI?.invoke(realtimeVoiceChannel, { type: 'available' }) === true,
})

type CallError = 'mic' | 'connect' | 'transcribe' | 'playback' | 'send' | CallSessionFailure

async function interruptSessionAgent(store: AcpChatStore, signal: AbortSignal): Promise<void> {
  const session = store.session
  if (!session || !store.affordances.canCancel) return
  const result = await session.cancelTurn()
  if (!result.success) throw new Error('Agent turn could not be cancelled')
  if (session.sessionState.current().activeTurnId === null) return
  await new Promise<void>((resolve, reject) => {
    let settled = false
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      unsubscribe()
      signal.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve()
    }
    const abort = () => finish(signal.reason instanceof Error ? signal.reason : new DOMException('Voice call ended', 'AbortError'))
    const check = () => {
      if (session.sessionState.current().activeTurnId === null) finish()
    }
    const unsubscribe = session.sessionState.onChange(check)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    else check()
  })
}

export function VoiceCallControl({ store, eligible, anchor }: { store: AcpChatStore; eligible: boolean; anchor: HTMLElement }) {
  return <VoiceCallEntry key={store.runtimeSessionId} eligible={eligible} sessionId={store.runtimeSessionId}
    deviceId={null} panel={anchor.closest<HTMLElement>('[data-session-chat-surface]')} store={store}
    send={(transcript, id) => sendThroughCustody(store, transcript, [], [], false, undefined, id)} />
}

export function VoiceCallEntry({ sessionId, eligible, deviceId, panel, panelRef, send, store, turns }: {
  sessionId: string
  eligible: boolean
  deviceId: string | null
  panel?: HTMLElement | null
  panelRef?: RefObject<HTMLElement | null>
  send: (text: string, id: string) => Promise<unknown>
  store?: AcpChatStore
  turns?: readonly TranscriptTurn[]
}) {
  const { translate } = useSessionMessages()
  const callerName = useShellIdentity()?.ownerName
  const call = useRef<AgentVoiceCall | null>(null)
  const sendRef = useRef(send)
  sendRef.current = send
  const transport = useMemo(() => {
    if (platform.kind === 'capacitor' && deviceId) return deviceVoiceCallTransport(deviceId)
    if (platform.kind === 'electron' && !deviceId) return desktopVoiceCallTransport
    return null
  }, [deviceId])
  const [appActive, setAppActive] = useState(true)
  const canProbe = eligible && transport !== null && appActive &&
    typeof globalThis.navigator?.mediaDevices?.getUserMedia === 'function' && typeof globalThis.AudioWorkletNode === 'function'
  const available = valueOf(useReplica(voiceCallAvailability, canProbe ? [deviceId] : null)) === true
  const canUseRealtime = valueOf(useReplica(realtimeAvailability, canProbe && store ? [] : null)) === true
  const [preferredMode, setPreferredMode] = useState<'single' | 'dual'>('dual')
  const [activeDual, setActiveDual] = useState(false)
  const [phase, setPhase] = useState<'idle' | 'connecting' | 'active'>('idle')
  const [muted, setMuted] = useState(false)
  const [level, setLevel] = useState(0)
  const [preferences, setPreferences] = useState<VoiceCallPreferences>({ speaker: 'default', rate: 0 })
  const [error, setError] = useState<{ kind: CallError; detail?: string } | null>(null)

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
  }, [])

  useEffect(() => {
    if (!canProbe || !available) return
    const stop = store && reaction(() => store.transcriptRevision, () => {
      const state = store.chatState.transcript.state
      call.current?.observeTranscript(state.committedTurns, state.activeTurnSnapshot ?? undefined)
    })
    return () => {
      stop?.()
      call.current?.close()
    }
  }, [canProbe, available, sessionId, store, transport])

  useEffect(() => {
    if (!turns) return
    for (const turn of turns) call.current?.observe(turn, Boolean(turn.outcome || turn.endedAt))
  }, [turns])

  const placeMobileEntry = useCallback((button: HTMLButtonElement | null) => {
    if (!deviceId) return
    const composer = button?.closest('[data-phone-capsule]')
    if (!composer) return
    composer.setAttribute('data-phone-voice-call', '')
    return () => { composer.removeAttribute('data-phone-voice-call') }
  }, [deviceId])

  if (!canProbe || !transport || !available) return null

  const start = () => {
    if (call.current) return
    setError(null)
    setMuted(false)
    setLevel(0)
    setPhase('connecting')
    const dual = canUseRealtime && preferredMode === 'dual'
    setActiveDual(dual)
    try {
      const instance = new AgentVoiceCall({
        sessionId,
        transport,
        greeting: () => pickCallGreeting(translate, callerName),
        prepare: signal => {
          if (deviceId) {
            const sessions = machineRpc(deviceId).sessions
            return prepareCallSession(() => sessions.lifeView(sessionId), () => sessions.lifeStart(sessionId), signal)
          }
          return prepareCallSession(() => readSessionLife(sessionId), () => startSessionLife(sessionId), signal)
        },
        send: (transcript, id) => sendRef.current(transcript, id),
        realtime: store && dual ? {
          acknowledgement: createWaitPhrasePicker(translate),
          needsPermission: turnId => {
            const state = store.session?.sessionState.current()
            return state?.activeTurnId === turnId && state.pendingPermissions.length > 0
          },
          cancel: async (id, turnId) => {
            const session = store.session
            if (!session) return { message: '当前会话未连接，无法停止任务。' }
            const state = session.sessionState.current()
            if (turnId && state.activeTurnId === turnId) {
              const result = await session.cancelTurn(turnId)
              return { message: result.success ? '已请求停止该任务，等待 Agent 确认。' : '停止请求失败。' }
            }
            const queued = state.queuedPrompts.find(prompt => prompt.clientMessageId === id)
            if (queued) {
              const result = await session.deleteQueuedPrompt(queued.id)
              return { message: result.success ? '已取消排队任务。' : '取消排队任务失败。', removed: result.success }
            }
            return { message: '没有确认该任务正在执行或排队，尚未停止。' }
          },
        } : undefined,
        interruptAgent: signal => store ? interruptSessionAgent(store, signal) : Promise.resolve(),
        error: (kind, detail) => setError({ kind, detail: detail ? messageForUser(new Error(detail)) : undefined }),
        activity: setLevel,
        closed: () => { call.current = null; setPhase('idle') },
      })
      instance.setPreferences(preferences)
      call.current = instance
      if (store) {
        const state = store.chatState.transcript.state
        instance.observeTranscript(state.committedTurns, state.activeTurnSnapshot ?? undefined)
      }
      void instance.start().then(() => { if (call.current === instance) setPhase('active') })
    } catch {
      setError({ kind: 'mic' })
      setPhase('idle')
    }
  }

  const label = translate('voice.call.start')
  const portalTarget = panel ?? panelRef?.current
  return <>
    <Hint label={label} side="top"><Button type="button" size="icon" variant="ghost"
      ref={placeMobileEntry} aria-label={label} aria-pressed={phase !== 'idle'} onClick={start}
      className={platform.kind === 'capacitor' ? '!size-11 !min-h-0 rounded-full' : '!size-[30px] !min-h-0 rounded-full'} data-voice-call-entry>
      <SoundWave size={19} />
    </Button></Hint>
    {portalTarget && (phase !== 'idle' || error) && createPortal(
      <div className={`pointer-events-none absolute inset-x-2 ${deviceId ? 'top-2' : 'top-14'} z-[var(--z-float)] flex flex-col items-center gap-2`}>
        {phase !== 'idle' && <div className="pointer-events-auto max-w-full"><VoiceCallToolbar
          connecting={phase === 'connecting'} muted={muted} level={level} preferences={preferences} activeDual={activeDual}
          mode={canUseRealtime ? preferredMode : undefined} onMode={setPreferredMode}
          onMute={() => { call.current?.mute(!muted); setMuted(!muted); setLevel(0) }}
          onEnd={() => call.current?.close()}
          onPreferences={value => { setPreferences(value); call.current?.setPreferences(value) }}
          onPreview={value => call.current?.preview(translate('voice.call.previewText'), value) ?? false}
        /></div>}
        {error && <span className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--card)] px-2 py-1 text-xs" role="alert">{translate(`voice.call.${error.kind}`)} {error.detail}</span>}
      </div>, portalTarget)}
  </>
}
