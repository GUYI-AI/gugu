import type { LifeView } from '@/session/shared/core/sessions/session-life'

export type CallSessionFailure = 'session-failed' | 'session-unavailable' | 'session-timeout'

/** A call is explicit start intent, just like the task page's Continue button. */
export async function prepareCallSession(
  read: () => Promise<LifeView>, start: () => Promise<void>, signal: AbortSignal,
  wait = () => new Promise<void>(resolve => setTimeout(resolve, 750)),
): Promise<{ kind: CallSessionFailure; detail?: string } | null> {
  const deadline = performance.now() + 30_000
  const before = await read()
  signal.throwIfAborted()
  if (before.kind === 'ready') return null
  if (before.kind === 'archived') return { kind: 'session-unavailable' }
  if (before.kind !== 'starting') await start()
  while (performance.now() < deadline) {
    signal.throwIfAborted()
    const view = await read()
    signal.throwIfAborted()
    if (view.kind === 'ready') return null
    if (view.kind === 'archived') return { kind: 'session-unavailable' }
    if (view.version > before.version) {
      if (view.kind === 'failed') return { kind: 'session-failed', detail: view.failure?.message }
      if (view.kind === 'dormant' && view.hold) return { kind: 'session-unavailable' }
    }
    await wait()
  }
  return { kind: 'session-timeout' }
}
