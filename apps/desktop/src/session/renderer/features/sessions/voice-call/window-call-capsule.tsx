import { useEffect, useState, useSyncExternalStore } from 'react'
import { useAvatarIdentity } from '@/lib/avatarIdentity'
import { Avatar } from '@/components/Avatar'
import { Button } from '@/components/ui/Button'
import { Mic, SoundWave } from '@/lib/icons'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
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

export function WindowCallCapsule() {
  const call = useSyncExternalStore(windowCall.subscribe, windowCall.get)
  const visibleSession = useSyncExternalStore(windowCall.subscribe, windowCall.visibleSession)
  const { translate } = useSessionMessages()
  const identity = useAvatarIdentity(call?.agentId ?? '')
  useEffect(() => () => windowCall.get()?.close(), [])
  if (!call || call.sessionId === visibleSession) return null
  const label = translate('voice.call.returnToSession', { name: call.agentName })
  return <div className="pointer-events-none fixed right-14 top-[calc(var(--window-titlebar-height)+var(--spacing)*2)] z-[var(--z-chrome)]">
    <Button type="button" variant="secondary" size="sm" data-window-voice-call
      className="pointer-events-auto gap-2 rounded-full border border-[var(--border)] bg-[var(--card)] px-2 shadow-md [-webkit-app-region:no-drag]"
      aria-label={label} title={label} onClick={call.returnToSession}>
      {call.agentId ? <Avatar size="xs" seed={call.agentId} name={call.agentName} avatarUrl={identity?.avatar} isAgent /> : <SoundWave size={16} />}
      {call.controls.muted && <span className="relative" role="img" aria-label={translate('voice.call.muted')}>
        <Mic size={14} /><span aria-hidden="true" className="absolute left-0 top-1/2 h-px w-full -rotate-45 bg-current" />
      </span>}
      {call.startedAt === null ? translate('voice.call.connecting') : <CallDuration startedAt={call.startedAt} />}
    </Button>
  </div>
}
