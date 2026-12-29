import { useEffect, useMemo, useRef, useState } from 'react'
import type { PendingPrompt } from '@gugu/session-chat-ui'
import { lifeIsStarting, startPhase, type LifeView } from '@/session/shared/core/sessions/session-life'
import { canStartFreshSession } from '@renderer/lib/core/sessions/session-recovery'
import { hostHeadRow } from '@/lib/sessionInput'
import { messageForUser } from '@/lib/userFacingError'
import { lifeNewer, lifeReadable, readLifeVia, watchLife } from '@renderer/features/sessions/stores/session-life-views'
import { machineRpc } from './sessionpage-rpc'
import { phoneLifeRoute } from './useSessionLifeView'

/** `after`: the view this attempt started after; only a newer one answers it (`lifeNewer`: a restarted host counts from 1). */
type RestartAttempt = { key: string; after: LifeView | null }

/** Restart is the desktop's existing host action; only its lifecycle, never a local timer, says Starting. */
export function useSessionRestart({ deviceId, projectId, sessionId, missing, online, local, onReady }: {
  deviceId: string; projectId: string; sessionId: string; missing: boolean; online: boolean; local: boolean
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
  const route = useMemo(() => phoneLifeRoute(deviceId, local, false), [deviceId, local])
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
      // A terminal resume of a lost thread only exits, so the host holds it as a failed start, not as 'missing'.
      const absent = rows[0]?.providerSessionState === 'missing' || life.kind === 'dormant' || life.kind === 'failed'
      if (active) setEligible(absent && !lifeIsStarting(life) && life.kind !== 'ready'
        && canStartFreshSession('provider_session_missing', rows[0]?.firstUtterance) ? key : null)
    }, () => { if (active) setEligible(null) })
    return () => { active = false }
  }, [deviceId, projectId, sessionId, missing, online, local, key, route])

  useEffect(() => {
    if (attempt?.key !== key || !online) return
    let active = true
    let settling = false
    // The hook's watch above brings the host's pushes and, when the link comes back (a new epoch: a restarted host counts
    // from 1), a fresh read.
    const life = lifeReadable(route, sessionId)
    const settle = async () => {
      settling = true
      try { await ready.current() } catch (cause) { if (active) setError({ key, message: messageForUser(cause) }) }
      if (active) setAttempt(null)
    }
    const look = () => {
      if (!active || settling) return
      const { view: next, error: failure } = life.get()
      // Nothing else may ever answer after a failed read, so it ends the attempt and the page can try again.
      if (failure !== null) { setError({ key, message: messageForUser(new Error(failure)) }); setAttempt(null); return }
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
    // Read first: it clears the failure an earlier attempt ended on.
    void readLifeVia(route, sessionId).then(look, look)
    const stop = life.subscribe(look)
    look()
    return () => { active = false; stop() }
  }, [attempt, key, route, sessionId, online])

  const start = async () => {
    if (inFlight.current?.key === key || !online || eligible !== key) return
    const after = view?.key === key ? view.value : baseline.current?.key === key ? baseline.current.view : null
    const request = { key, after }
    inFlight.current = request
    setAttempt(request)
    setBusy(key); setError(null); setView(null)
    try {
      const host = machineRpc(deviceId, local)
      await host.sessions.restartSession(projectId, sessionId)
      restarted.current = request
      // The host may have pushed its final resting view before this acknowledgement; no other push need follow.
      recheck.current()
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
  // Only a live attempt is starting: one a failed read ended leaves its last view, which nothing will update.
  const starting = attempt?.key === key ? startPhase(life) : undefined
  const head = life && starting ? hostHeadRow(life) : undefined
  const pendingPrompt: PendingPrompt | null = head?.going
    ? { id: head.messageId, text: head.body, starting, held: true, ...(head.sentAt !== undefined ? { sentAt: head.sentAt } : {}) }
    : null
  return {
    canStartFresh: missing && eligible === key && life?.kind !== 'failed' && life?.kind !== 'ready',
    busy: busy === key || (attempt?.key === key && life?.kind !== 'failed'),
    refreshing: attempt?.key === key && life?.kind === 'ready',
    pendingPrompt,
    // What this page's own restart call raised. A start the host holds as failed is the conversation's row
    // (useHostStartFailure), ❌ said a second time here.
    error: error?.key === key ? error.message : null,
    startFresh: start,
  }
}
