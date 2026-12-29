import { useEffect, useRef, useState, type ComponentProps } from 'react'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { Avatar } from '@/components/Avatar'
import { useAvatarIdentity } from '@/lib/avatarIdentity'
import { Button } from '@/components/ui/Button'
import { Hint } from '@/components/ui/Tooltip'
import { ComposerMic, EndCall, SoundWave } from '@/lib/icons'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { CallSettingsButton } from './call-settings-button'
import type { CallDoing } from './voice-call'

const callButtonClass = 'size-9 min-h-9 shrink-0 rounded-full max-[719px]:size-11 max-[719px]:min-h-11'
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

export function CallDuration({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000))
  return <span className="tabular-nums">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span>
}

export function VoiceCallToolbar({ agentId, agentName, connecting, muted, level, doing, startedAt, onMute, onEnd, activeDual, settings }: {
  agentId?: string | null
  agentName?: string
  activeDual: boolean
  connecting: boolean
  muted: boolean
  level: number
  doing: CallDoing
  startedAt: number | null
  onMute: () => void
  onEnd: () => void
  settings: Pick<ComponentProps<typeof CallSettingsButton>, 'account' | 'canUseRealtime'>
}) {
  const { translate } = useSessionMessages()
  const muteLabel = translate(muted ? 'voice.call.unmute' : 'voice.call.mute')
  const endLabel = translate('voice.call.end')
  return (
    <section data-voice-call-toolbar aria-label={translate('voice.call.start')} className="max-w-full">
      <div className="flex items-center gap-2 rounded-full border border-[var(--fg)]/8 bg-[var(--card)] p-2 text-[var(--fg)] shadow-[0_2px_7px_rgb(0_0_0/0.06)]">
        <CallAvatar agentId={agentId} agentName={agentName} connecting={connecting} level={muted ? 0 : level} />
        <span role="status" className="sr-only">{translate(connecting ? 'voice.call.connecting' : activeDual ? 'voice.call.activeDual' : 'voice.call.active')}</span>
        <span className="flex min-w-24 flex-col pr-2 text-sm leading-tight" data-voice-call-doing={connecting ? undefined : doing}>
          <span className="truncate">{translate(connecting ? 'voice.call.connecting' : muted && doing === 'listening' ? 'voice.call.muted' : `voice.call.${doing}`)}</span>
          {startedAt !== null && <span className="text-xs text-[var(--text-secondary)]"><CallDuration startedAt={startedAt} /></span>}
        </span>
        <Hint label={muteLabel} side="bottom"><Button type="button" size="icon" variant="ghost" className={`relative text-[var(--fg)] ${callButtonClass}`} aria-label={muteLabel} disabled={connecting} aria-pressed={muted} onClick={onMute}><ComposerMic size={18} />{muted && <span aria-hidden="true" className="pointer-events-none absolute h-px w-5 -rotate-45 bg-current" />}</Button></Hint>
        <CallSettingsButton {...settings} disabled={connecting} className={callButtonClass} />
        <Hint label={endLabel} side="bottom"><Button type="button" size="icon" variant="danger" className={callButtonClass} aria-label={endLabel} onClick={onEnd}><EndCall size={18} /></Button></Hint>
      </div>
    </section>
  )
}
