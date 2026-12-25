/**
 * @@@window-device-actions - Accounts in their own processes: the clipboard, notifications, the screen, the system's
 * permissions and the person's grants are the window's. An account process keeps each call's bookkeeping
 * (core/cloud/deviceActionHost.ts) and asks the window everything else, over the one link it has to it
 * (server/window-calls.ts): which actions there are, whether one may run, to run it, to connect a group.
 *
 * Two kinds of waiting are kept apart. A question the window answers by itself has WINDOW_ANSWER_MS. An action, or a
 * connect that waits for a person, takes as long as it takes: the call's own time limit ends it, or the link going away.
 */
import { randomUUID } from 'node:crypto'
import type { DeviceActionCallRecord, DeviceActionPermit, DeviceActionProvider, DeviceActionRunContext } from '@gugu/core/cloud/deviceActionHost'
import { DEVICE_ACTION_PROTOCOL_VERSION, type DeviceActionsCapability, type DeviceActionsReadFailure } from '@gugu/core/shared/deviceActions'
import type { DeviceActionsConnectResult } from '../../shared/device-actions-ipc'
import { WINDOW_ACCOUNT_NOT_SHOWN } from '../foundation/server/attach-protocol'
import type { Outcome } from './catalog'

export const DEVICE_ACTIONS_WINDOW_CALL = 'deviceActions'
const WINDOW_ANSWER_MS = 10_000

export type UngrantedGroup = { group: string; groupTitle: Record<'zh-CN' | 'en-US', string> }

/** What a call needs of this computer, wherever it is done: here, or in the window. */
export interface ComputerActions {
  provider: DeviceActionProvider
  /** A read failure: what it can do is not known, which is never "nothing". */
  capability(): DeviceActionsCapability | DeviceActionsReadFailure | null
  ungrantedGroup(action: string): Promise<UngrantedGroup | null> | UngrantedGroup | null
  /** `stopped`: whoever asked is gone; what the person answers after that connects nothing. */
  connect(group: string, stopped?: AbortSignal): Promise<DeviceActionsConnectResult>
}

type Ask =
  /** Answered at once, or once it is no longer `known`. */
  | { op: 'capability'; known?: number }
  | { op: 'permit'; action: string }
  | { op: 'preflight'; action: string; args: Record<string, unknown> }
  /** Answered as soon as it has started; `next` answers with what it says, then with its outcome. */
  | { op: 'run'; run: string; action: string; args: Record<string, unknown>; callId: string; caller?: DeviceActionRunContext['caller']; remainingMs?: number }
  | { op: 'next'; run: string }
  | { op: 'cancel'; run: string }
  | { op: 'record'; entry: DeviceActionCallRecord }
  | { op: 'ungrantedGroup'; action: string }
  | { op: 'connect'; group: string }
type Said = { note: string } | { outcome: Outcome }

type Run = { account: string; controller: AbortController; note?: string; outcome?: Outcome; tell?: () => void }

/** The window's end. `account` is the one its link names, never one a request says; ssh-link-ipc.ts let through only the shown one. */
export function createWindowActionsAnswer(actions: ComputerActions) {
  const runs = new Map<string, Run>()
  let version = 1
  let moved = Promise.withResolvers<void>()

  const runOf = (id: string, account: string): Run => {
    const run = runs.get(id)
    if (!run || run.account !== account) throw new Error('No such device action is running')
    return run
  }
  const start = (ask: Extract<Ask, { op: 'run' }>, account: string): void => {
    const run: Run = { account, controller: new AbortController() }
    runs.set(ask.run, run)
    const started = Date.now()
    // The grants are kept here, so they are read here too, whatever the account process asked before.
    void Promise.resolve(actions.provider.permit(ask.action)).then((permit): Promise<Outcome> | Outcome => {
      if (!permit.ok) return permit
      // Stopped in the meantime: not even begun.
      run.controller.signal.throwIfAborted()
      return actions.provider.run(ask.action, ask.args, {
        callId: ask.callId,
        ...(ask.caller ? { caller: ask.caller } : {}),
        signal: run.controller.signal,
        ...(ask.remainingMs === undefined ? {} : { remainingMs: () => Math.max(0, started + ask.remainingMs! - Date.now()) }),
        note: (text) => { run.note = text; run.tell?.() },
      })
    }).catch((error: unknown): Outcome => ({ ok: false, code: 'execution_failed', message: error instanceof Error ? error.message : String(error) }))
      .then((outcome) => { run.outcome = outcome; run.tell?.() })
  }
  /** Waits for the person as long as they take; the account going, or the window leaving it, ends it as it ends an action. */
  const connect = async (group: string, account: string): Promise<DeviceActionsConnectResult> => {
    const id = randomUUID(), controller = new AbortController()
    runs.set(id, { account, controller })
    try {
      return await actions.connect(group, controller.signal)
    } finally {
      runs.delete(id)
    }
  }
  const next = (id: string, run: Run): Promise<Said> => new Promise((resolve) => {
    const tell = () => {
      if (run.outcome) {
        runs.delete(id)
        resolve({ outcome: run.outcome })
      } else if (run.note !== undefined) {
        const note = run.note
        run.note = run.tell = undefined
        resolve({ note })
      } else run.tell = tell
    }
    tell()
  })
  const stop = (whose: (account: string) => boolean): void => {
    for (const [id, run] of runs) {
      if (!whose(run.account)) continue
      runs.delete(id)
      run.controller.abort(new Error('The account process that asked for this is gone'))
    }
  }

  return {
    /** What this computer can do for an agent is not what it was (a grant, a system permission). */
    changed(): void {
      version += 1
      moved.resolve()
      moved = Promise.withResolvers<void>()
    },
    /** The account's process, or the link to it, is gone: nobody waits for what it had running. */
    accountGone: (account: string) => stop((of) => of === account),
    stopOthers: (account: string | null) => stop((of) => of !== account),
    async answer(params: unknown, account: string): Promise<unknown> {
      const ask = params as Ask
      switch (ask.op) {
        case 'capability':
          if (ask.known === version) await moved.promise
          return { version, capability: actions.capability() }
        case 'permit': return actions.provider.permit(ask.action)
        case 'preflight': return (await actions.provider.preflight?.(ask.action, ask.args)) ?? null
        case 'run': return start(ask, account)
        case 'next': return next(ask.run, runOf(ask.run, account))
        case 'cancel': return runs.get(ask.run)?.account === account ? runs.get(ask.run)!.controller.abort(new Error('cancelled')) : undefined
        case 'record': return actions.provider.record?.(ask.entry)
        case 'ungrantedGroup': return actions.ungrantedGroup(ask.action)
        case 'connect': return connect(ask.group, account)
        default: throw new Error(`unknown device action question: ${String((ask as { op?: unknown }).op)}`)
      }
    },
  }
}

const NOT_ANSWERING = 'Gugu\'s window process on this computer did not answer'
const UNSURE = ' The action may already have been done: check before trying again.'

function failure(error: unknown, started: boolean): { ok: false; code: 'not_granted' | 'revoked' | 'execution_failed' | 'no_answer'; message: string } {
  const { code, message } = error as { code?: unknown; message?: unknown }
  if (code === WINDOW_ACCOUNT_NOT_SHOWN) {
    return { ok: false, code: started ? 'revoked' : 'not_granted', message: `Gugu on this computer shows another account now, so this account may not use this computer.${started ? UNSURE : ' Nothing was done. It works again once the person switches back.'}` }
  }
  if (code === 'answer_too_large') return { ok: false, code: 'execution_failed', message: `The action was done, but its result is too large to hand back: ${String(message)}` }
  return { ok: false, code: 'no_answer', message: `${NOT_ANSWERING} (${String(message ?? error)}).${started ? UNSURE : ' Nothing was done.'}` }
}

/** The account process's end. */
export function createWindowActions(deps: {
  call(ask: Ask): Promise<unknown>
  /** Runs each time the window's link opens. */
  onAttached(listener: () => void): () => void
  log: { warn(fields: Record<string, unknown>, msg: string): void }
  answerMs?: number
}): ComputerActions & { onChanged(listener: () => void): () => void; dispose(): void } {
  const listeners = new Set<() => void>()
  let known: { version: number; capability: DeviceActionsCapability | null } | null = null
  let following = 0

  const ask = async <T>(question: Ask): Promise<T> => {
    const ms = deps.answerMs ?? WINDOW_ANSWER_MS
    const late = Promise.withResolvers<never>()
    const timer = setTimeout(() => late.reject(new Error(`no answer within ${ms / 1000} seconds`)), ms)
    try {
      return await Promise.race([deps.call(question) as Promise<T>, late.promise])
    } finally {
      clearTimeout(timer)
    }
  }

  // What the computer can do, first and then each time it changes; the window's next link asks afresh.
  const follow = async (): Promise<void> => {
    const mine = ++following
    for (let version: number | undefined; mine === following;) {
      const said = await deps.call({ op: 'capability', ...(version === undefined ? {} : { known: version }) }) as NonNullable<typeof known>
      if (mine !== following) return
      version = said.version
      known = said
      for (const listener of listeners) listener()
    }
  }
  const detach = deps.onAttached(() => {
    void follow().catch((error: unknown) => deps.log.warn({ err: String(error) }, 'device actions: the window stopped saying what this computer can do'))
  })

  const provider: DeviceActionProvider = {
    manifest: () => known?.capability?.actions ?? [],
    permit: (action) => ask<DeviceActionPermit>({ op: 'permit', action }).catch((error: unknown) => failure(error, false)),
    preflight: (action, args) => ask<Outcome | null>({ op: 'preflight', action, args }).catch((error: unknown) => failure(error, false)),
    async run(action, args, ctx) {
      const run = randomUUID()
      const cancel = () => { void ask({ op: 'cancel', run }).catch(() => undefined) }
      ctx.signal.addEventListener('abort', cancel, { once: true })
      try {
        await ask({ op: 'run', run, action, args, callId: ctx.callId, ...(ctx.caller ? { caller: ctx.caller } : {}), ...(ctx.remainingMs ? { remainingMs: ctx.remainingMs() } : {}) })
        for (;;) {
          const said = await deps.call({ op: 'next', run }) as Said
          if ('outcome' in said) return said.outcome
          ctx.note(said.note)
        }
      } catch (error) {
        cancel()
        return failure(error, true)
      } finally {
        ctx.signal.removeEventListener('abort', cancel)
      }
    },
    record: (entry) => {
      void ask({ op: 'record', entry }).catch((error: unknown) => deps.log.warn({ err: String(error), callId: entry.callId }, 'device actions: the window did not take a recent call'))
    },
  }
  return {
    provider,
    // The window links up right after this process starts, and says it then.
    capability: () => known ? known.capability : { v: DEVICE_ACTION_PROTOCOL_VERSION, read_error: `${NOT_ANSWERING} yet` },
    // The window not answering is said by `permit`, which every call asks next.
    ungrantedGroup: (action) => ask<UngrantedGroup | null>({ op: 'ungrantedGroup', action }).catch(() => null),
    async connect(group) {
      try {
        return await deps.call({ op: 'connect', group }) as DeviceActionsConnectResult
      } catch (error) {
        const { code, message } = failure(error, true)
        return { ok: false, code, message }
      }
    },
    onChanged(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    dispose() {
      following += 1
      detach()
    },
  }
}
