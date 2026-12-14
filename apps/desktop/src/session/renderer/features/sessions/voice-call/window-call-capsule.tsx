import { useEffect, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '@/components/ui/Button'
import { ComposerMic, EndCall } from '@/lib/icons'
import { readShellSlots } from '@/lib/shellSlots'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { trackCallSurface } from './call-transition'
import { CallAvatar } from './voice-call-toolbar'
import { windowCall } from './window-call'

function CallDuration({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000))
  return <span className="tabular-nums">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span>
}

function subscribeSlot(listener: () => void) {
  return readShellSlots()?.subscribeSlots(listener) ?? (() => undefined)
}

export function WindowCallCapsule() {
  const call = useSyncExternalStore(windowCall.subscribe, windowCall.get)
  const inConversation = useSyncExternalStore(windowCall.subscribe, windowCall.isCallVisible)
  const slot = useSyncExternalStore(subscribeSlot, () => readShellSlots()?.getSlots().get('sidebar-voice-call'))
  const { translate } = useSessionMessages()
  useEffect(() => () => windowCall.get()?.close(), [])
  if (!call || inConversation || !slot) return null
  const { connecting, muted, level, onMute, onEnd } = call.controls
  const label = translate('voice.call.returnToSession', { name: call.agentName })
  const muteLabel = translate(muted ? 'voice.call.unmute' : 'voice.call.mute')
  const endLabel = translate('voice.call.end')
  return createPortal(
    <div ref={trackCallSurface} data-window-voice-call=""
      className="group/call relative mx-auto mt-1.5 flex h-10 items-center rounded-full border border-[var(--fg)]/8 bg-[var(--card)] text-[var(--fg)] shadow-[0_2px_7px_rgb(0_0_0/0.06)] [-webkit-app-region:no-drag] in-data-compact:w-10">
      <button type="button" className="flex size-full min-w-0 cursor-pointer items-center gap-1.5 rounded-full px-1 text-sm in-data-compact:justify-center"
        aria-label={label} title={label} onClick={call.returnToSession}>
        <CallAvatar compact agentId={call.agentId} agentName={call.agentName} connecting={connecting} level={muted ? 0 : level} />
        {muted && <span className="absolute bottom-0 right-0 hidden size-3.5 place-items-center rounded-full bg-[var(--card)] in-data-compact:grid" role="img" aria-label={translate('voice.call.muted')}>
          <ComposerMic size={10} /><span className="absolute h-px w-2.5 -rotate-45 bg-current" />
        </span>}
        <span className="flex-1 truncate text-left in-data-compact:hidden">{call.agentName}</span>
        <span className="flex w-17 shrink-0 items-center justify-center gap-1.5 text-xs text-[var(--file-green)] transition-opacity group-hover/call:opacity-0 group-has-[:focus-visible]/call:opacity-0 in-data-compact:hidden">
          {muted ? <span className="relative" role="img" aria-label={translate('voice.call.muted')}>
            <ComposerMic size={14} /><span className="absolute left-0 top-1/2 h-px w-full -rotate-45 bg-current" />
          </span> : !connecting && <span aria-hidden="true" className="flex items-center gap-0.5">
            {[7, 13, 9, 15, 6].map(height => <i key={height} className="w-0.5 rounded-full bg-current motion-safe:transition-transform" style={{ height, transform: `scaleY(${0.3 + 0.7 * level})` }} />)}
          </span>}
          {call.startedAt === null ? translate('voice.call.connecting') : <CallDuration startedAt={call.startedAt} />}
        </span>
      </button>
      <div className="pointer-events-none absolute right-1 flex gap-1 opacity-0 transition-opacity group-hover/call:pointer-events-auto group-hover/call:opacity-100 group-has-[:focus-visible]/call:pointer-events-auto group-has-[:focus-visible]/call:opacity-100 in-data-compact:hidden">
        <Button type="button" variant="secondary" size="icon" className="relative size-8 min-h-8 rounded-full" disabled={connecting} aria-pressed={muted} aria-label={muteLabel} title={muteLabel} onClick={onMute}>
          <ComposerMic size={16} />{muted && <span className="absolute h-px w-4 -rotate-45 bg-current" />}
        </Button>
        <Button type="button" variant="danger" size="icon" className="size-8 min-h-8 rounded-full" aria-label={endLabel} title={endLabel} onClick={onEnd}><EndCall size={16} /></Button>
      </div>
    </div>, slot,
  )
}
