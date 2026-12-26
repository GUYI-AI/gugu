import { useEffect, useMemo, useRef, useState } from 'react'
import type { PendingPrompt } from '@gugu/session-chat-ui'
import { lifeIsStarting, startPhase, type LifeView } from '@/session/shared/core/sessions/session-life'
import { canStartFreshSession } from '@renderer/lib/core/sessions/session-recovery'
import { hostHeadRow } from '@/lib/sessionInput'
import { messageForUser } from '@/lib/userFacingError'
import { startFailureText } from '@renderer/features/sessions/gugu-reason'
import { translateSessionMessage } from '@/session/renderer/localization/locale-store'
import { lifeNewer, lifeReadable, readLifeVia, watchLife } from '@renderer/features/sessions/stores/session-life-views'
import { machineRpc } from './sessionpage-rpc'
import { phoneLifeRoute } from './useSessionLifeView'

/** `after`: the view this attempt started after; only a newer one answers it (`lifeNewer`: a restarted host counts from 1). */
type RestartAttempt = { key: string; after: LifeView | null }

/** Restart is the desktop's existing host action; only its lifecycle, never a local timer, says Starting. */
export function useSessionRestart({ deviceId, projectId, sessionId, missing, online, local, machine, onReady }: {
  deviceId: string; projectId: string; sessionId: string; missing: boolean; online: boolean; local: boolean
  /** The name of the other computer it runs on; null = this one. */
  machine: string | null
  onReady(): void | Promise<void>
}) {
  const key = `${deviceId}:${sessionId}:${local}`
  const current = useRef(key)
  current.current = key
  const ready = useRef(onReady)
  ready.current = onReady
  const inFlight = useRef<RestartAttempt | null>(null)
  const observed = useRef<RestartAttempt | null>(null)
  const restarted = useRef<RestartAttempt | null>(null)
  const recheck = useRef(() => {})
  const baseline = useRef<{ key: string; view: LifeView } | null>(null)
  const route = useMemo(() => phoneLifeRoute(deviceId, local), [deviceId, local])
  // Held while the hook lives: the baseline and an attempt's answers are views of one mirror entry, so their versions
  // compare (`lifeNewer`) unless the link came back between them.
  useEffect(() => watchLife(route, sessionId), [route, sessionId])
  const [eligible, setEligible] = useState<string | null>(null)
  const [attempt, setAttempt] = useState<RestartAttempt | null>(null)
  const [view, setView] = useState<{ key: string; value: LifeView } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<{ key: string; message: string } | null>(null)

  useEffect(() => {
    if (!missing || !online) { setEligible(null); return }
    let active = true
    const host = machineRpc(deviceId, local)
    void Promise.all([host.sessions.getUnarchivedSession(projectId, sessionId), readLifeVia(route, sessionId)]).then(([rows, life]) => {
      if (active) baseline.current = { key, view: life }
      const absent = rows[0]?.providerSessionState === 'missing' || life.kind === 'dormant'
      if (active) setEligible(absent && !lifeIsStarting(life) && life.kind !== 'ready'
        && canStartFreshSession('provider_session_missing', rows[0]?.firstUtterance) ? key : null)
    }, () => { if (active) setEligible(null) })
    return () => { active = false }
  }, [deviceId, projectId, sessionId, missing, online, local, key, route])

  useEffect(() => {
    if (attempt?.key !== key || !online) return
    let active = true
    let settling = false
    // The host's pushes and, when the link comes back (a new epoch: a restarted host counts from 1), a fresh read.
    const release = watchLife(route, sessionId, () => true)
    const life = lifeReadable(route, sessionId)
    const settle = async () => {
      settling = true
      try { await ready.current() } catch (cause) { if (active) setError({ key, message: messageForUser(cause) }) }
      if (active) setAttempt(null)
    }
    const look = () => {
      if (!active || settling) return
      const { view: next, error: failure } = life.get()
      if (failure !== null) setError({ key, message: messageForUser(new Error(failure)) })
      if (!next || !lifeNewer(next, attempt.after)) return
      observed.current = attempt
      setView({ key, value: next })
      setError(null)
      if (next.kind === 'ready') { void settle(); return }
      if (next.kind === 'dormant' && next.hold !== null) { setAttempt(null); return }
      // A session whose first turn ran restarts with nothing to run: resting with nothing pending settles it.
      if (next.kind === 'dormant' && !next.pending.count && restarted.current === attempt) void settle()
    }
    recheck.current = look
    const stop = life.subscribe(look)
    void readLifeVia(route, sessionId).then(look, look)
    look()
    return () => { active = false; stop(); release() }
  }, [attempt, key, route, sessionId, online])

  const start = async (fresh: boolean) => {
    if (inFlight.current?.key === key || !online || (fresh && eligible !== key)) return
    const after = view?.key === key ? view.value : baseline.current?.key === key ? baseline.current.view : null
    const request = { key, after }
    inFlight.current = request
    setAttempt(request)
    setBusy(key); setError(null); setView(null)
    try {
      const host = machineRpc(deviceId, local)
      if (fresh) {
        await host.sessions.restartSession(projectId, sessionId)
        restarted.current = request
        // The host may have pushed its final resting view before this acknowledgement; no other push need follow.
        recheck.current()
      } else await host.sessions.lifeStart(sessionId, 'retry')
    } catch (cause) {
      // Once the host has progressed, its lifecycle settles this attempt even if the RPC acknowledgement is lost.
      if (current.current === key && inFlight.current === request && observed.current !== request) {
        setAttempt(null); setError({ key, message: messageForUser(cause) })
      }
    } finally {
      if (inFlight.current === request) {
        inFlight.current = null
        if (current.current === key) setBusy(null)
      }
    }
  }
  const life = view?.key === key ? view.value : null
  const starting = startPhase(life)
  const head = life && starting ? hostHeadRow(life) : undefined
  const pendingPrompt: PendingPrompt | null = head?.going
    ? { id: head.messageId, text: head.body, starting, held: true, ...(head.sentAt !== undefined ? { sentAt: head.sentAt } : {}) }
    : null
  return {
    canStartFresh: missing && eligible === key && life?.kind !== 'failed' && life?.kind !== 'ready',
    busy: busy === key || (attempt?.key === key && life?.kind !== 'failed'),
    refreshing: attempt?.key === key && life?.kind === 'ready',
    pendingPrompt,
    // A failed start says the same line as the desktop chat panel: its error as is.
    error: error?.key === key ? error.message
      : life?.failure ? startFailureText(life.failure.message, translateSessionMessage, machine) : null,
    startFresh: () => start(true),
    retry: life?.kind === 'failed' ? () => start(false) : null,
  }
}
