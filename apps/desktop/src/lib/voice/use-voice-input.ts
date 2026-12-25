import { useCallback, useContext, useEffect, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import type { ComposerVoice, PromptEditorRef } from '@gugu/session-ui/react/components'
import { notify, dismissNotice } from '@/lib/notices'
import { creditExhaustionPrompt } from '@/lib/billing/creditExhaustion'
import { platform } from '@/platform'
import { SurfaceShownContext } from '@/lib/retainedSurface'
import { getRendererSession, observeRendererSession } from '@/lib/sessionPublication'
import { translateSessionMessage as translate } from '@renderer/localization/locale-store'
import { captureMicrophone, type MicrophoneCapture } from './microphone'
import { isMicrophoneDenied } from './microphone-denied'
import { segmentTranscriber } from './segment-transcription'
import { RealtimeTranscription, type VoiceFailure, type VoiceState } from './realtime-transcription'

import type { VoiceAccess } from './voice-access'
import { createGatewayVoiceAccess } from './voice-models'
import { askVoiceConsent, hasVoiceConsent } from './voice-consent'
import { transcriptConverter, transcriptionLanguage, transcriptScript } from './voice-language'
import { link } from '@/lib/connection/link'
import { readDevicePreferences } from '@/lib/devicePreferences'
import { getLocaleSnapshot, i18n } from '@/i18n'
import { openCreditSettings } from '@/lib/billing/settingsDestination'
import { rendererLogger } from '@/lib/log'

const log = rendererLogger('voice/input')

type Draft = NonNullable<ReturnType<PromptEditorRef['beginDictation']>>
interface Run {
  abort: AbortController
  draft: Draft
  access: VoiceAccess
  userId?: string
  client?: RealtimeTranscription
  microphone?: MicrophoneCapture
  finishing?: Promise<boolean>
  failed: boolean
  stopped?: boolean
  editable?: boolean
}
const IDLE: VoiceState = { recording: false, pending: false, offline: false }
/** Levels kept for the recording row's wave: a bar is 2px wide and 2px apart, so 600 fill a 2400px row. */
const LEVELS = 600
/** The refusals that say more than "it failed". */
const REFUSAL_COPY = new Map<string | undefined, Parameters<typeof translate>[0]>([
  ['signed_out', 'guguCatalog.reason.signed-out'],
  ['membership_required', 'guguCatalog.reason.membership-required'],
  ['team_member_monthly_cap_reached', 'transcript.allowanceReached'],
  ['team_credits_exhausted', 'transcript.sharedCreditsExhausted'],
])

/** What a refused microphone says and where it is changed. */
export const microphoneDeniedNotice = { title: () => translate('voice.denied'), description: () => translate('voice.deniedDescription'),
  action: { label: () => translate('voice.openSettings'), onClick: () => { void platform.openSystemPermissionSettings('microphone') } } }

export function useVoiceInput(editor: RefObject<PromptEditorRef | null>, createAccess: () => VoiceAccess = createGatewayVoiceAccess, enabled = true, placement?: Parameters<PromptEditorRef['beginDictation']>[0]) {
  const [state, setState] = useState(IDLE)
  const [denied, setDenied] = useState(false)
  const [levels, setLevels] = useState<readonly number[]>([])
  /** Where this recording is, the only record of it. `kept` is `done` with the words already the draft's to edit. */
  const [step, setStep] = useState<ComposerVoice['phase'] | 'kept'>()
  /** This recording has written a word. */
  const [words, setWords] = useState(false)
  const [failures, setFailures] = useState(0)
  const current = useRef<Run | null>(null)
  const retry = useRef<symbol | undefined>(undefined)
  const shown = useContext(SurfaceShownContext)
  const asking = useRef(false)
  const available = useRef(enabled && shown)
  available.current = enabled && shown
  const cancel = useCallback((restore = true) => {
    const run = current.current
    current.current = null
    if (retry.current) dismissNotice('voice-input')
    retry.current = undefined
    if (run) {
      run.abort.abort(); run.client?.dispose(); run.access.dispose()
      if (restore) run.draft.restore()
      else run.draft.partial([])
    }
    setState(IDLE); setLevels([]); setStep(undefined)
  }, [])
  const failed = useCallback((kind: VoiceFailure, reason?: string) => {
    const run = current.current
    if (!run) return
    if (kind === 'incomplete') {
      run.draft.retain?.()
      if (!available.current || document.hidden) { cancel(false); return }
      run.finishing = undefined
      setLevels([]); setState(IDLE); setStep(undefined)
      const attempt = retry.current = Symbol()
      const again = () => {
        const client = current.current?.client
        if (retry.current !== attempt || !client?.incomplete) return
        retry.current = undefined
        setStep(current.current?.editable ? 'kept' : 'done')
        dismissNotice('voice-input')
        void client.retry()
      }
      notify({ key: 'voice-input', ongoing: true, tier: 'error', title: () => translate('voice.incomplete'),
        action: { label: () => translate('common.retry'), onClick: again } })
      return
    }
    if (kind === 'offline-timeout') { if (!run.microphone) run.abort.abort() }
    else {
      if (reason !== 'signed_out') run.draft.retain?.()
      run.failed = true
      setFailures(count => count + 1)
      cancel(false)
    }
    // The voice service itself has no upstream credit: a retry now cannot help. The code goes to the log, not the
    // notice; the draft is kept above.
    if (reason === 'insufficient_quota' || reason === 'credit_balance_exhausted') {
      log.warn({ reason }, 'voice service refused: upstream has no credit')
      notify({ key: 'voice-input', ongoing: true, tier: 'error', title: () => translate('voice.serviceUnavailable'),
        description: () => translate('voice.serviceUnavailableDescription') })
      return
    }
    // The service offers no transcription here: retrying cannot help, so say only that.
    if (reason === 'model_unavailable' || reason === 'not_offered') { notify({ key: 'voice-input', ongoing: true, tier: 'error', title: () => translate('voice.unavailable') }); return }
    if (kind === 'device-free-credits-full') {
      notify({ key: 'voice-input', ongoing: true, tier: 'error', title: () => translate('voice.failed'),
        description: () => i18n.t('usage.na.deviceFull', { ns: 'settings' }),
        action: { label: () => translate('subscriptions.gugu.manage'), onClick: openCreditSettings } })
      return
    }
    if (reason === 'credits_exhausted' || reason === 'no_credits') {
      const { text, action } = creditExhaustionPrompt(translate)
      notify({ key: 'voice-input', ongoing: true, tier: 'error', title: text, action })
      return
    }
    const descriptionKey = kind === 'offline-timeout' ? 'voice.offlineTimeout' : REFUSAL_COPY.get(reason) ?? 'voice.failedDescription'
    notify({ key: 'voice-input', ongoing: true, tier: 'error', title: () => translate('voice.failed'),
      description: () => translate(descriptionKey) })
  }, [cancel])
  const finish = useCallback((send = false): Promise<boolean> => {
    const run = current.current
    if (!run) return Promise.resolve(false)
    // An explicit Send after Stop submits exactly the visible draft. No late
    // response may then insert words into this or the next message.
    if (send && run.editable) { cancel(false); return Promise.resolve(true) }
    if (run.finishing) return run.finishing
    if (run.client?.incomplete) {
      run.client.acceptPreview()
      dismissNotice('voice-input')
      return Promise.resolve(true)
    }
    if (!send) {
      run.stopped = true
      if (run.draft.retain?.()) run.editable = true
    }
    setStep(run.editable ? 'kept' : 'done')
    run.finishing = (async () => {
      try {
        await run.microphone?.stop()
        run.microphone = undefined
        if (current.current !== run) return false
        await run.client?.finish(send ? 'send' : 'stop')
        if (current.current !== run || run.client?.incomplete) return false
        run.access.dispose()
        current.current = null; setState(IDLE); setLevels([]); setStep(undefined)
        return !run.failed
      } catch { if (current.current === run) failed('transcription'); return false }
    })()
    return run.finishing
  }, [cancel, failed])
  /** Asks this account once. The composer or the account may have changed by the time the person answers. */
  const consent = useCallback(async (userId: string | undefined) => {
    asking.current = true
    const agreed = await askVoiceConsent(userId).finally(() => { asking.current = false })
    return agreed && available.current && !document.hidden && getRendererSession()?.user.id === userId
  }, [])
  const start = useCallback(async () => {
    if (current.current?.editable || current.current?.client?.incomplete) cancel(false)
    if (!available.current || document.hidden || current.current || asking.current) return
    const userId = getRendererSession()?.user.id
    if (!hasVoiceConsent(userId) && !await consent(userId)) return
    const draft = editor.current?.beginDictation(placement)
    if (!draft) return
    const run: Run = { abort: new AbortController(), draft, access: createAccess(), userId, failed: false }
    current.current = run; setStep('prep'); setWords(false)
    // A new attempt: the last one's failure card is over (kept in the bell), so a failure now arrives as a new one.
    dismissNotice('voice-input')
    const runFailed = (kind: VoiceFailure, reason?: string) => { if (current.current === run) failed(kind, reason) }
    try {
      // The microphone opens with the tap, so words said while the rest starts are not lost. They wait here.
      const held: Uint8Array[] = []
      const microphone = captureMicrophone(run.abort.signal, (pcm, level) => {
        if (current.current !== run) return
        // Stop is offered only once something can take the words: before that a tap is the cancel it says it is.
        if (run.client) { run.client.audio(pcm); setStep(now => now === 'prep' ? 'live' : now) }
        else held.push(pcm)
        setLevels(previous => [...previous.slice(1 - LEVELS), level])
      }, () => runFailed('transcription'))
      // Awaited below; a refusal before then is not an unhandled rejection.
      microphone.catch(() => {})
      const choice = readDevicePreferences().voiceInputLanguage
      const locale = getLocaleSnapshot().resolvedLocale
      const convert = await transcriptConverter(transcriptScript(choice, locale))
      // Send can end a run before its client exists; the microphone opened for it closes here.
      if (current.current !== run) { run.abort.abort(); return }
      const language = transcriptionLanguage(choice, locale)
      const client = new RealtimeTranscription({
        connect: () => run.access.connect(), language, files: segmentTranscriber(run.userId, language),
        autoStop: () => { if (current.current === run) void finish() },
        append: segments => flushSync(() => { if (segments.some(Boolean)) setWords(true); draft.append(segments.map(convert)) }),
        partial: segments => {
          if (segments.some(Boolean)) setWords(true)
          draft.partial(segments.map(convert))
          // A short utterance may get its first word after Stop.
          if (run.stopped && segments.some(Boolean) && draft.retain?.()) {
            run.editable = true
            setStep('kept')
          }
        }, failure: runFailed,
        changed: next => { if (current.current === run) setState(next) },
        completed: () => {
          if (current.current !== run || run.finishing) return
          retry.current = undefined
          run.access.dispose(); current.current = null; setState(IDLE); setLevels([]); setStep(undefined)
        } })
      run.client = client
      // The connection starts beside the microphone. Only this run retains the PCM.
      void client.start()
      if (current.current !== run) return
      // Nothing can arrive between these lines, so the held frames stay in order.
      for (const pcm of held) client.audio(pcm)
      if (held.length) setStep(now => now === 'prep' ? 'live' : now)
      run.microphone = await microphone
      if (current.current !== run) { await run.microphone.stop(); return }
      setDenied(false)
    } catch (error) {
      if (run.abort.signal.aborted) return
      const permission = isMicrophoneDenied(error)
      setDenied(permission)
      setFailures(count => count + 1)
      cancel(false)
      notify({ key: 'voice-input', ongoing: true, tier: 'error',
        ...(permission ? microphoneDeniedNotice : { title: () => translate('voice.failed'), description: () => translate('voice.failedDescription') }) })
    }
  }, [createAccess, editor, cancel, failed, finish, consent, placement])
  useEffect(() => {
    const online = () => current.current?.client?.reconnectNow()
    const unsubscribe = observeRendererSession(({ session }) => {
      const run = current.current
      if (run && run.userId !== session?.user.id) failed('transcription', 'signed_out')
    })
    const stopBack = link.onBack(online)
    return () => { stopBack(); unsubscribe(); cancel(false) }
  }, [cancel, failed])
  useEffect(() => {
    const hidden = () => {
      const run = current.current
      if (!run || (enabled && shown && !document.hidden)) return
      if (!run.microphone || run.client?.incomplete || run.finishing) {
        run.draft.retain?.()
        cancel(false)
      } else void finish()
    }
    hidden()
    document.addEventListener('visibilitychange', hidden)
    return () => document.removeEventListener('visibilitychange', hidden)
  }, [enabled, shown, finish, cancel])
  const phase = step === 'kept' ? 'done' : step
  const pending = state.pending && step !== 'kept'
  const busy = step === 'prep' || step === 'done' || pending && !state.recording
  const voice: ComposerVoice = { ...state, pending, busy, denied, levels, phase, words, failures, start: () => { void start() }, cancel: () => cancel(),
    dismiss: () => { const run = current.current; if (run?.finishing) run.client?.stopWaiting(); else cancel(false) }, stop: () => { void finish() }, send: () => {} }
  return { voice, finish, active: () => current.current !== null }
}
