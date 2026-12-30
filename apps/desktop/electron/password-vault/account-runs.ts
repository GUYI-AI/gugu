import { randomUUID } from 'node:crypto'
import { createLogger } from '../lib/logger'
import type { PasswordRunRequest } from '@gugu/core/shared/passwordBetaProtocol'
import { openPasswordRequest, passwordRunStarting, RUN_RESULT_LOST, unlessStopping } from './beta-messages'
import type { RunAnswer, RunEnded, RunInput, RunOutput } from './beta-run'
import type { RemoteCaller, WindowRun } from './server-delivery'

/**
 * @@@password-run-in-window - password_run for an Agent of an account that has its own process. The window keeps the
 * vault, shows the card and runs the command (beta-run.ts, the same rules as with one process); the values never leave it.
 * This side has the session: it says whether the session may run such a command, both when the Agent asks and when the
 * person has allowed it (`mayRun`, asked by the window), holds the request's Ask, and tells the Agent how it ended.
 *
 * What ends here (a no where the session is, the session archived or deleted) is ended here first and then told to the
 * window: from that moment `mayRun` lets nothing start, whatever the window was answered meanwhile. A no that comes after
 * the yes changes nothing; a session that is gone stops the running command too.
 *
 * How it ended is one question that waits at the window for as long as the request lives. A link that breaks answers it:
 * the window ends what waits or runs for a process it lost (beta-host.ts passwordAccountProcessLost).
 */
export interface AccountRunHost {
  ask<T>(payload: WindowRun): Promise<T>
  /** passwordRunRefusal of the session, which is in this process. */
  refusal(sessionId: string): Promise<string | null>
  deliver(result: RunEnded, output?: RunOutput | { error: string }): Promise<void>
}
type RunCheck = { requestId: string; sessionId: string; start: boolean }
const NOT_WAITING = 'This request is no longer waiting for an answer; nothing ran.'

let current: ReturnType<typeof createAccountPasswordRuns> | undefined
/** The window asks (emdash-main-bridge.ts accountAppWorkspace): why the command may not run, or null. */
export function mayRunPasswordCommand(check: RunCheck): Promise<string | null> {
  if (!current) throw new Error('password_run_unavailable')
  return current.mayRun(check)
}

export function createAccountPasswordRuns(host: AccountRunHost) {
  /** `asked`: the one yes was taken. `allowed`: and the session may run it, so the command may have started. */
  type Open = { caller: RemoteCaller; asked: boolean; allowed: boolean; ended?: 'rejected' | 'invalidated' }
  const open = new Map<string, Open>()
  /** Nothing starts any more. `rejected` leaves one already allowed to end as its command does; `invalidated` stops it. */
  async function end(requestId: string, run: Open, decision: 'rejected' | 'invalidated'): Promise<void> {
    if (run.allowed && decision === 'rejected') return
    run.ended ??= decision
    await host.ask({ op: 'runEnd', caller: run.caller, requestId, decision })
  }

  async function follow(view: PasswordRunRequest, run: Open) {
    const { requestId } = view
    const answer = await host.ask<RunAnswer>({ op: 'runResult', caller: run.caller, requestId })
      .catch(async (): Promise<RunAnswer> => { await unlessStopping(); return run.allowed ? { decision: 'allowed', output: { error: RUN_RESULT_LOST } } : { decision: 'invalidated' } })
    open.delete(requestId)
    // Ended after it was allowed: the window's answer says how the command it stopped ended, not that nothing ran.
    const { output, ...ended }: RunAnswer = run.ended && !run.allowed ? { decision: run.ended } : answer
    await host.deliver({ request: view, ...ended }, output)
  }

  const runs = {
    async request(caller: RemoteCaller, toolScope: string, input: RunInput) {
      const requestId = randomUUID(), run: Open = { caller, asked: false, allowed: false }
      open.set(requestId, run)
      try {
        const { view, ...answer } = await host.ask<{ status: string; view?: PasswordRunRequest }>({ op: 'run', requestId, caller, toolScope, ...input })
        if (!view) { open.delete(requestId); return answer }
        await openPasswordRequest(view, () => end(requestId, run, 'rejected'), () => !run.asked, () => end(requestId, run, 'invalidated'))
        void follow(view, run).catch((error: unknown) => createLogger('password-vault').error({ code: error instanceof Error ? error.message : 'unknown' },
          'password run result not delivered: the Agent was not told how its request ended'))
        return answer
      } catch (error) {
        open.delete(requestId)
        await end(requestId, run, 'invalidated').catch(() => {})
        throw error
      }
    },
    /** Only for a request this process has open, of that session. The one that starts it is taken once, whatever its answer. */
    async mayRun({ requestId, sessionId, start }: RunCheck): Promise<string | null> {
      const run = open.get(requestId)
      if (!run || run.caller.sessionId !== sessionId || run.asked || run.ended) return NOT_WAITING
      run.asked = start
      const refused = await host.refusal(sessionId)
      if (start && refused === null) await passwordRunStarting(sessionId, requestId)
      // Ended while the session was looked at.
      if (run.ended) return NOT_WAITING
      run.allowed = start && refused === null
      return refused
    },
  }
  current = runs
  return runs
}
