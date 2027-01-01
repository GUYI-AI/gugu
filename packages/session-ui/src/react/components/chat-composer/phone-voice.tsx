import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { SPEECH_LEVEL } from '@gugu/session-shared/voice-level'
import { ComposerMic, PhoneChatMic } from '../../../icons'
import { useMessages } from '../../localization/message-provider'
import type { ComposerVoice } from './composer-voice'
import { ComposerToolbarButton } from './composer-toolbar-button'
import './phone-voice.css'

/* The phone chat's dictation states, as signed (design 手机语音输入, 12-24): the microphone turns into five dots, then a
   wave that follows the voice, with light spreading from it under the words. One key in the corner the whole time. */

/** About 0.4 s of speech with no word yet. */
const HEARD_FRAMES = 4
const PREP_WORDS_AFTER_MS = 600
const QUIET_AFTER_MS = 3500

export type PhoneVoiceHint = 'prep' | 'live' | 'got' | 'quiet' | 'off' | 'done'

/** True once `phase` has lasted `ms`. */
function useLasted(phase: ComposerVoice['phase'], on: ComposerVoice['phase'], ms: number) {
  const [lasted, setLasted] = useState(false)
  useEffect(() => {
    if (phase !== on) return
    const timer = setTimeout(() => setLasted(true), ms)
    return () => { clearTimeout(timer); setLasted(false) }
  }, [phase, on, ms])
  return lasted
}

/** What the composer says about the recording, where the next words will be. */
export function usePhoneVoiceHint(voice: ComposerVoice | undefined): PhoneVoiceHint | undefined {
  const phase = voice?.phase
  const slow = useLasted(phase, 'prep', PREP_WORDS_AFTER_MS)
  const long = useLasted(phase, 'live', QUIET_AFTER_MS)
  if (!voice || !phase) return
  // A microphone that opens at once shows only the dots: the words would flash.
  if (phase === 'prep') return slow ? 'prep' : undefined
  if (voice.offline) return 'off'
  const heard = voice.levels.filter(level => level > SPEECH_LEVEL).length
  if (phase === 'done') return heard && !voice.words ? 'done' : undefined
  if (voice.words) return
  if (heard >= HEARD_FRAMES) return 'got'
  // No cause is named: a quiet room behind noise suppression reads as silence too.
  return long && !heard ? 'quiet' : 'live'
}

const HINT_KEYS: Record<PhoneVoiceHint, string> = { prep: 'voice.prep', live: 'voice.live', got: 'voice.got', quiet: 'voice.quiet', off: 'voice.offlinePhone', done: 'voice.finishing' }

/** The words for an empty box. */
export function phoneVoiceHintKey(hint: PhoneVoiceHint) { return HINT_KEYS[hint] }

/** The shorter words that stand beside the microphone once the box has text. */
function tipKey(hint: PhoneVoiceHint | undefined, multiline: boolean) {
  if (!hint || hint === 'done') return
  if (hint === 'live') return 'voice.liveShort'
  if (hint === 'off') return multiline ? 'voice.offlinePhone' : 'voice.offlineShort'
  return HINT_KEYS[hint]
}

/** The phone chat composer's marks: where Send or the tip needs room, and which state it is in. */
export function phoneVoiceAttributes(voice: ComposerVoice | undefined, hint: PhoneVoiceHint | undefined, send: boolean, hasText: boolean | undefined) {
  return {
    'data-phone-draft-send': send || !!voice?.phase && hasText || undefined,
    'data-voice-state': voice?.phase,
    'data-voice-off': hint === 'off' || hint === 'quiet' || undefined,
  }
}

function useShake(failures: number | undefined) {
  const [shake, setShake] = useState(false)
  const seen = useRef(failures)
  useEffect(() => {
    if (failures === seen.current) return
    seen.current = failures
    setShake(true)
    const timer = setTimeout(() => setShake(false), 360)
    return () => { clearTimeout(timer); setShake(false) }
  }, [failures])
  return shake
}

/** Start, cancel while opening, stop; after Stop it waits, unless the service is unreachable. Send never shares the corner. */
function tapOf(voice: ComposerVoice) {
  if (voice.phase === 'prep') return voice.dismiss
  if (voice.phase === 'live') return voice.stop
  if (voice.phase === 'done') return voice.offline ? voice.dismiss : undefined
  return voice.start
}

function labelKey({ phase, offline }: ComposerVoice) {
  if (phase === 'prep') return 'voice.cancel'
  if (phase === 'done' && offline) return 'voice.stopWaiting'
  return phase ? 'voice.stop' : 'voice.start'
}

export function PhoneVoiceMicrophone({ voice, disabled, desktop }: { voice: ComposerVoice; disabled: boolean; desktop?: boolean }) {
  const { translate } = useMessages()
  const MicrophoneButton = voice.button ?? ComposerToolbarButton
  const shake = useShake(voice.failures)
  const { phase } = voice
  return <MicrophoneButton data-voice-microphone data-denied={voice.denied || undefined} data-shake={shake || undefined}
    data-listening={phase === 'live' || undefined} disabled={disabled || !phase && voice.busy}
    aria-disabled={phase === 'done' && !voice.offline || undefined}
    aria-label={translate(labelKey(voice))}
    onPointerDown={event => event.preventDefault()} onClick={() => tapOf(voice)?.()}>
    {desktop ? <ComposerMic /> : <PhoneChatMic />}
    <span data-phone-voice-wave aria-hidden="true">{[0, 1, 2, 3, 4].map(i => <i key={i} style={{ '--i': i } as CSSProperties} />)}</span>
  </MicrophoneButton>
}

/** How loud each bar is against the middle one, which is the newest frame; its neighbours are 100 and 200 ms older. */
const BAR_SHARE = [0.6, 0.86, 1, 0.8, 0.52]

interface Meter { peak: number; recent: number[]; v: number; w: number; bars: number[] }
const still = (): Meter => ({ peak: 0.2, recent: [], v: 0, w: 0, bars: [2, 2, 2, 2, 2] })

/** Against the loudest of late, so a quiet phone and a loud one both move. */
function shape(meter: Meter, level: number) {
  meter.peak = Math.max(level, 0.2, meter.peak * 0.985)
  return level < 0.04 ? 0 : Math.min(1, level / meter.peak) ** 2.4
}

/** One frame toward the newest levels: quick up, slow down. Returns false once everything has come to rest. */
function step(meter: Meter, live: boolean, elapsed: number, now: number) {
  const ease = (from: number, to: number, up: number, down: number) => from + (to - from) * (1 - Math.exp(-elapsed / (to > from ? up : down)))
  // A breath while the person pauses.
  meter.v = ease(meter.v, live ? Math.max(meter.recent[0] ?? 0, 0.07 + 0.05 * Math.sin(now / 620)) : 0, 55, 240)
  meter.w = ease(meter.w, live ? meter.recent[2] ?? 0 : 0, 160, 420)
  meter.bars = meter.bars.map((height, i) => ease(height, 2 + 9.5 * (live ? (meter.recent[Math.abs(i - 2)] ?? 0) * BAR_SHARE[i] : 0), 45, 120))
  return live || meter.v > 0.005 || meter.bars.some(height => height > 2.05)
}

/** Writes the voice onto the composer as CSS variables every frame, without a React render. */
function useVoiceMeter(voice: ComposerVoice, layer: React.RefObject<HTMLDivElement | null>) {
  const meter = useRef(still())
  const live = voice.phase === 'live'
  useEffect(() => {
    const level = voice.levels.at(-1)
    if (level === undefined) { meter.current.recent = []; return }
    meter.current.recent = [shape(meter.current, level), ...meter.current.recent].slice(0, 3)
  }, [voice.levels])
  useEffect(() => {
    const composer = layer.current?.closest<HTMLElement>('[data-slot="composer"]')
    if (!composer || !voice.phase) return
    let frame = 0
    let last = performance.now()
    const paint = (now: number) => {
      const moving = step(meter.current, live, Math.min(50, Math.max(0, now - last)), now)
      last = now
      const { v, w, bars } = meter.current
      composer.style.setProperty('--voice-v', v.toFixed(3))
      composer.style.setProperty('--voice-w', w.toFixed(3))
      bars.forEach((height, i) => composer.style.setProperty(`--voice-y${i}`, `${Math.max(2, height).toFixed(2)}px`))
      if (moving) frame = requestAnimationFrame(paint)
    }
    frame = requestAnimationFrame(paint)
    return () => cancelAnimationFrame(frame)
  }, [live, voice.phase, layer])
}

/** A tick in the hand when it starts hearing and when it stops. */
function useVoiceTick(phase: ComposerVoice['phase']) {
  const was = useRef(phase)
  useEffect(() => {
    const before = was.current
    was.current = phase
    if (phase !== before && (phase === 'live' || before === 'live')) navigator.vibrate?.(10)
  }, [phase])
}

/** The light under the words and the tip beside the microphone. */
export function PhoneVoiceLayer({ voice, hint, multiline }: { voice: ComposerVoice; hint: PhoneVoiceHint | undefined; multiline: boolean }) {
  const { translate } = useMessages()
  const layer = useRef<HTMLDivElement>(null)
  useVoiceMeter(voice, layer)
  useVoiceTick(voice.phase)
  const tip = tipKey(hint, multiline)
  // The tip keeps its words while it fades out.
  const [shown, setShown] = useState(tip)
  if (tip && tip !== shown) setShown(tip)
  return <>
    <div ref={layer} data-phone-voice-glow="" aria-hidden="true"><div data-phone-voice-aura=""><i /><i data-phone-voice-trail="" /></div><div data-phone-voice-edge="" /></div>
    <span data-phone-voice-tip="" data-on={tip ? '' : undefined} aria-hidden={tip ? undefined : true}>{shown ? translate(shown) : ''}</span>
  </>
}
