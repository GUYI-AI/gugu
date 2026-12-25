import { useEffect, useId, useRef, useState } from 'react'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { Avatar } from '@/components/Avatar'
import { useAvatarIdentity } from '@/lib/avatarIdentity'
import { Button } from '@/components/ui/Button'
import { DropdownMenu, DropdownMenuRadioItem } from '@/components/ui/Menu'
import { Switch } from '@/components/ui/Switch'
import { Hint } from '@/components/ui/Tooltip'
import { Check, ChevronDown, ComposerMic, EndCall, Play, Settings, SoundWave } from '@/lib/icons'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import type { VoiceCallPreferences } from '../../../../../../shared/agent-voice-call'
import { readCallSettings, updateCallSettings } from './call-settings'
import { RealtimePromptButton } from './realtime-prompt-button'

const callButtonClass = 'size-9 min-h-9 shrink-0 rounded-full max-[719px]:size-11 max-[719px]:min-h-11'
const quietButtonClass = `${callButtonClass} border-[var(--fg)]/10 bg-[var(--card)] shadow-[0_2px_8px_rgb(0_0_0/0.06)] hover:shadow-[0_3px_10px_rgb(0_0_0/0.10)] active:shadow-none`
function CallWaveRing({ level }: { level: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const opacityRef = useRef(0)
  const previousLevel = useRef(0)

  useEffect(() => {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return
    // The call meter reports microphone RMS multiplied by ten.
    const amplitude = Math.max(0, Math.min(1, (level - 0.09) * 1.2))
    if (amplitude > 0) previousLevel.current = amplitude
    const target = Math.min(1, amplitude * 4)
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const color = getComputedStyle(canvas).color
    let frame: number
    const draw = (timestamp: number) => {
      const opacity = opacityRef.current + (target - opacityRef.current) * 0.24
      opacityRef.current = opacity
      context.setTransform(3, 0, 0, 3, 0, 0)
      context.clearRect(0, 0, 44, 44)
      if (Math.max(target, opacity) <= 0.008) return

      drawWaveRing(context, reducedMotion.matches ? 0 : timestamp / 1_000,
        previousLevel.current, color, opacity)
      frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [level])

  return <canvas ref={canvasRef} width={132} height={132} aria-hidden="true" data-call-level-ring
    className="pointer-events-none absolute inset-0 size-full text-[var(--file-blue)]" />
}

function drawWaveRing(context: CanvasRenderingContext2D, time: number, level: number, color: string, opacity: number) {
  context.beginPath()
  for (let index = 0; index <= 96; index++) {
    const angle = index / 96 * Math.PI * 2
    const ripple = Math.sin(angle * 5 - time * 5) * 0.65 + Math.sin(angle * 9 + time * 6) * 0.35
    const radius = 16.4 + ripple * level * 4
    const x = 22 + Math.cos(angle) * radius
    const y = 22 + Math.sin(angle) * radius
    if (index === 0) context.moveTo(x, y)
    else context.lineTo(x, y)
  }
  context.closePath()
  context.lineWidth = 1.55
  context.lineJoin = 'round'
  context.strokeStyle = color
  context.globalAlpha = opacity * 0.86
  context.stroke()
}

export function CallAvatar({ agentId, agentName, connecting, level, compact = false }: {
  agentId?: string | null
  agentName?: string
  connecting: boolean
  level: number
  compact?: boolean
}) {
  const identity = useAvatarIdentity(agentId ?? '')
  return (
    <span data-voice-call-avatar className={`relative grid shrink-0 place-items-center ${compact ? 'size-8' : 'size-10'}`}>
      {connecting ? <span data-call-connecting><LoadingIndicator size="inline" /></span> : <>
        {agentId ? <Avatar size={compact ? 'xs' : 24} seed={agentId} name={agentName ?? agentId} avatarUrl={identity?.avatar} isAgent />
          : <span className="grid size-6 place-items-center rounded-full bg-[var(--muted)]"><SoundWave size={compact ? 14 : 16} /></span>}
        <CallWaveRing level={level} />
      </>}
    </span>
  )
}

const voices = ['default', 'xiaohe', 'vivi', 'yunzhou', 'xiaotian'] as const

type CallMode = 'single' | 'dual'

export function CallModeOptions({ mode, onMode, label }: {
  mode: CallMode | null
  onMode: (value: CallMode) => void
  label: string
}) {
  const { translate } = useSessionMessages()
  return <div role="radiogroup" aria-label={label} className="grid gap-2">
    {(['single', 'dual'] as const).map(value => (
      <Button key={value} type="button" variant="option" size="option" role="radio"
        aria-checked={mode === value} tabIndex={mode === value || (!mode && value === 'single') ? 0 : -1}
        onClick={() => onMode(value)} onKeyDown={event => {
          if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(event.key)) return
          event.preventDefault()
          const button = event.currentTarget
          const other = value === 'single' ? button.nextElementSibling : button.previousElementSibling
          if (other instanceof HTMLButtonElement) { other.focus(); other.click() }
        }}>
        <span className="flex flex-col gap-1">
          <span>{translate(`voice.call.mode.${value}`)}</span>
          <span className="whitespace-nowrap text-xs font-normal text-[var(--text-secondary)]">{translate(`voice.call.modeHint.${value}`)}</span>
        </span>
        {mode === value && <Check className="ml-auto shrink-0" size={18} aria-hidden />}
      </Button>
    ))}
  </div>
}

export function VoiceCallToolbar({ agentId, agentName, connecting, muted, level, preferences, onMute, onEnd, onPreferences, onPreview, activeDual, mode, onMode }: {
  agentId?: string | null
  agentName?: string
  activeDual: boolean
  mode?: 'single' | 'dual'
  onMode: (mode: 'single' | 'dual') => void
  connecting: boolean
  muted: boolean
  level: number
  preferences: VoiceCallPreferences
  onMute: () => void
  onEnd: () => void
  onPreferences: (value: VoiceCallPreferences) => void
  onPreview: (value: VoiceCallPreferences) => boolean
}) {
  const { translate } = useSessionMessages()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [notice, setNotice] = useState<'previewBusy' | 'nextVoice' | null>(null)
  const [greetOnConnect, setGreetOnConnect] = useState(() => readCallSettings().greetOnConnect)
  const settingsId = useId()
  const settingsLabel = translate('voice.call.settings')
  const muteLabel = translate(muted ? 'voice.call.unmute' : 'voice.call.mute')
  const endLabel = translate('voice.call.end')
  const voiceName = translate(`voice.call.${preferences.speaker}`)
  const changeVoice = (value: VoiceCallPreferences) => {
    onPreferences(value)
    setNotice(activeDual ? 'nextVoice' : null)
  }
  return (
    <section data-voice-call-toolbar aria-label={translate('voice.call.start')} className="flex max-w-full flex-col items-center gap-2">
      <div className="flex items-center gap-2 rounded-full border border-[var(--fg)]/8 bg-[var(--card)] p-2 text-[var(--fg)] shadow-[0_2px_7px_rgb(0_0_0/0.06)]">
        <CallAvatar agentId={agentId} agentName={agentName} connecting={connecting} level={muted ? 0 : level} />
        <span role="status" className="sr-only">{translate(connecting ? 'voice.call.connecting' : activeDual ? 'voice.call.activeDual' : 'voice.call.active')}</span>
        <Hint label={settingsLabel} side="bottom"><Button type="button" size="icon" variant="ghost" className={quietButtonClass} aria-label={settingsLabel} aria-expanded={settingsOpen} aria-controls={settingsOpen ? settingsId : undefined} disabled={connecting} onClick={() => { setSettingsOpen(!settingsOpen); setNotice(null) }}><Settings size={17} /></Button></Hint>
        <Hint label={muteLabel} side="bottom"><Button type="button" size="icon" variant="ghost" className={`relative ${quietButtonClass}`} aria-label={muteLabel} disabled={connecting} aria-pressed={muted} onClick={onMute}><ComposerMic size={17} />{muted && <span aria-hidden="true" className="pointer-events-none absolute h-px w-5 -rotate-45 bg-current" />}</Button></Hint>
        <Hint label={endLabel} side="bottom"><Button type="button" size="icon" variant="danger" className={callButtonClass} aria-label={endLabel} onClick={onEnd}><EndCall size={17} /></Button></Hint>
      </div>
      {settingsOpen && <div id={settingsId} className="w-max min-w-[min(16rem,100%)] max-w-full space-y-1 rounded-[var(--radius-xl)] border border-[var(--border)] bg-[var(--card)] px-3 py-2 text-[var(--fg)] shadow-[0_2px_7px_rgb(0_0_0/0.06)]">
        {mode && <div className="space-y-1 text-xs">
          <span>{translate('voice.call.nextMode')}</span>
          <CallModeOptions label={translate('voice.call.nextMode')} mode={mode} onMode={onMode} />
        </div>}
        <div className="flex min-h-9 items-center justify-between gap-2 text-xs">
          <span>{translate('voice.call.speaker')}</span>
          <div className="flex min-w-0 items-center gap-1">
            <DropdownMenu.Root modal={false}>
              <DropdownMenu.Trigger render={<Button type="button" size="sm" variant="ghost" className="min-w-0 px-2"
                aria-label={`${translate('voice.call.speaker')} ${voiceName}`}>
                <span className="truncate">{voiceName}</span><ChevronDown className="size-3.5 text-[var(--text-secondary)]" aria-hidden />
              </Button>} />
              <DropdownMenu.Content align="end">
                <DropdownMenu.RadioGroup value={preferences.speaker} onValueChange={speaker => changeVoice({ ...preferences, speaker })}>
                  {voices.map(speaker => <DropdownMenuRadioItem key={speaker} value={speaker}>{translate(`voice.call.${speaker}`)}</DropdownMenuRadioItem>)}
                </DropdownMenu.RadioGroup>
              </DropdownMenu.Content>
            </DropdownMenu.Root>
            <Hint label={translate('voice.call.preview', { voice: voiceName })}>
              <Button type="button" size="icon" variant="ghost" aria-label={translate('voice.call.preview', { voice: voiceName })}
                onClick={() => setNotice(onPreview(preferences) ? null : 'previewBusy')}><Play className="size-3.5" /></Button>
            </Hint>
          </div>
        </div>
        <label className="flex min-h-9 items-center gap-3 text-xs">
          <span>{translate('voice.call.rate')}</span>
          <input type="range" min={-25} max={50} step={5} value={preferences.rate} className="min-w-0 flex-1 accent-[var(--primary)]"
            onChange={event => changeVoice({ ...preferences, rate: event.currentTarget.valueAsNumber })} />
          <span className="w-10 text-right tabular-nums text-[var(--text-secondary)]" aria-hidden>{((100 + preferences.rate) / 100).toFixed(2)}×</span>
        </label>
        {notice && <div className="pb-1 text-xs text-[var(--text-secondary)]" role="status">{translate(`voice.call.${notice}`)}</div>}
        <div className="flex min-h-9 items-center justify-between gap-2 border-t border-[var(--border)] pt-1">
          <span id={`${settingsId}-greet`} className="text-xs">{translate('voice.call.greetOnConnect')}</span>
          <Switch checked={greetOnConnect} aria-labelledby={`${settingsId}-greet`} onCheckedChange={checked => {
            updateCallSettings({ greetOnConnect: checked })
            setGreetOnConnect(checked)
          }} />
        </div>
        <RealtimePromptButton key={mode ?? 'single'} mode={mode ?? 'single'} />
      </div>}
    </section>
  )
}
