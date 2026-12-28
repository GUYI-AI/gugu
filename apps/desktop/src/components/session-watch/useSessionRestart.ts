import { useEffect, useRef, useState } from 'react'
import type { PendingPrompt } from '@gugu/session-chat-ui'
import { lifeIsStarting, startPhase, type LifeView } from '@/session/shared/core/sessions/session-life'
import { canStartFreshSession } from '@renderer/lib/core/sessions/session-recovery'
import { hostHeadRow } from '@/lib/sessionInput'
import { messageForUser } from '@/lib/userFacingError'
import { sessionStartFailure } from '@renderer/features/sessions/session-input-failure-copy'
import { translateSessionMessage } from '@/session/renderer/localization/locale-store'
import { machineRpc } from './sessionpage-rpc'
import { recoverTimelineRead } from './timeline-read-recovery'

type RestartAttempt = { key: string; afterVersion: number }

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
  const baseline = useRef<{ key: string; version: number } | null>(null)
  const [eligible, setEligible] = useState<string | null>(null)
  const [attempt, setAttempt] = useState<RestartAttempt | null>(null)
  const [view, setView] = useState<{ key: string; value: LifeView } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<{ key: string; message: string } | null>(null)

  useEffect(() => {
    if (!missing || !online) { setEligible(null); return }
    let active = true
    const host = machineRpc(deviceId, local)
    void Promise.all([host.sessions.getUnarchivedSession(projectId, sessionId), host.sessions.lifeView(sessionId)]).then(([rows, life]) => {
      if (active) baseline.current = { key, version: life.version }
      const absent = rows[0]?.providerSessionState === 'missing' || life.kind === 'dormant'
      if (active) setEligible(absent && !lifeIsStarting(life) && life.kind !== 'ready'
        && canStartFreshSession('provider_session_missing', rows[0]?.firstUtterance) ? key : null)
    }, () => { if (active) setEligible(null) })
    return () => { active = false }
  }, [deviceId, projectId, sessionId, missing, online, local, key])

  useEffect(() => {
    if (attempt?.key !== key || !online) return
    let active = true
    const recoveryAbort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      try {
        const next = await recoverTimelineRead(() => machineRpc(deviceId, local).sessions.lifeView(sessionId), recoveryAbort.signal)
        if (!active) return
        if (next.version > attempt.afterVersion) {
          observed.current = attempt
          setView({ key, value: next })
          setError(null)
          if (next.kind === 'ready') {
            try { await ready.current() } catch (cause) { if (active) setError({ key, message: messageForUser(cause) }) }
            if (active) setAttempt(null)
            return
          }
          if (next.kind === 'dormant' && next.hold !== null) { setAttempt(null); return }
          // A session whose first turn ran restarts with nothing to run: resting with nothing pending settles it.
          if (next.kind === 'dormant' && !next.pending.count && restarted.current === attempt) {
            try { await ready.current() } catch (cause) { if (active) setError({ key, message: messageForUser(cause) }) }
            if (active) setAttempt(null)
            return
          }
        }
      } catch (cause) {
        if (!active) return
        setError({ key, message: messageForUser(cause) })
      }
      if (active) timer = setTimeout(() => { void poll() }, 500)
    }
    void poll()
    return () => { active = false; recoveryAbort.abort(); clearTimeout(timer) }
  }, [attempt, key, deviceId, sessionId, online, local])

  const start = async (fresh: boolean) => {
    if (inFlight.current?.key === key || !online || (fresh && eligible !== key)) return
    const afterVersion = view?.key === key ? view.value.version : baseline.current?.key === key ? baseline.current.version : 0
    const request = { key, afterVersion }
    inFlight.current = request
    setAttempt(request)
    setBusy(key); setError(null); setView(null)
    try {
      const host = machineRpc(deviceId, local)
      if (fresh) {
        await host.sessions.restartSession(projectId, sessionId)
        restarted.current = request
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
  const failed = life?.failure ? sessionStartFailure(life.failure, translateSessionMessage, machine) : null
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
    // A failed start says the same line as the desktop chat panel; what was raised is behind 详情 on the conversation's row.
    error: error?.key === key ? error.message : failed?.text ?? null,
    startFresh: () => start(true),
    retry: life?.kind === 'failed' ? () => start(false) : null,
  }
}
