import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { computerPageAction } from '../session/main/core/browser/computer-page-view'
import { bindComputerTabs } from './computer-tab-host'
import { createComputerRepl, type ComputerRun } from './computer-repl'
import { COMPUTER_GUIDE } from './computer-guide'
import type { GuguMcpContext } from '../acp-engine-utils'

const handle = z.string().uuid()
const address = z.string().min(1).max(16_384)
/** All a script can say to the host. Who is asking is the host's own knowledge, so no command has a place for it. */
const computerCommand = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('state') }).strict(),
  z.object({ kind: z.literal('tab'), link: address }).strict(),
  z.object({ kind: z.literal('open'), url: address }).strict(),
  z.object({ kind: z.literal('act'), handle, action: computerPageAction }).strict(),
  z.object({ kind: z.literal('close'), handle }).strict(),
  z.object({ kind: z.literal('release'), handle }).strict(),
])

type Lease = Awaited<ReturnType<ReturnType<typeof bindComputerTabs>['borrow']>>
/** A target the script holds. Its page is given back when the session has been still for a while, and borrowed again at its next action. */
interface Held { link: string; lease: Lease }
const IDLE_MS = 60_000

export type ComputerSession = ReturnType<typeof createComputerSession>

/** One session's computer: its script, and the pages the script holds. Ends with the session's grant. */
export function createComputerSession(tabs: ReturnType<typeof bindComputerTabs>, lifetime: AbortSignal) {
  const held = new Map<string, Held>()
  let guided = false
  let guide = false
  let idle: NodeJS.Timeout | undefined
  const giveBack = async () => { await Promise.allSettled([...held.values()].map(({ lease }) => lease.release())) }

  async function hold(link: string, signal: AbortSignal) {
    const known = [...held].find(([, target]) => target.link === link)
    const lease = known && !known[1].lease.signal.aborted ? known[1].lease : await tabs.borrow(link, lifetime)
    if (signal.aborted) { await lease.release(); signal.throwIfAborted() }
    const id = known?.[0] ?? randomUUID()
    held.set(id, { link, lease })
    return { handle: id, link, kind: lease.kind === 'browser' ? 'web' : lease.kind, title: lease.title }
  }
  async function leaseOf(id: string, signal: AbortSignal): Promise<Lease> {
    const target = held.get(id)
    if (!target) throw new Error('That target was given back. Get it again with cua.getTab(link).')
    if (target.lease.signal.aborted) await hold(target.link, signal)
    return held.get(id)!.lease
  }

  const repl = createComputerRepl(async (asked, signal) => {
    const parsed = computerCommand.safeParse(asked)
    if (!parsed.success) throw new Error(parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; '))
    const command = parsed.data
    switch (command.kind) {
      case 'state': {
        if (!guided) guide = guided = true
        return { tabs: await tabs.list(signal), chrome: 'not connected' }
      }
      case 'tab': return hold(command.link, signal)
      case 'open': return hold(await tabs.open(command.url, signal), signal)
      case 'act': {
        const lease = await leaseOf(command.handle, signal)
        try { return await lease.act(command.action, signal) }
        // Stopped half way: a key or button may still be down, and giving the page back lets go of it.
        finally { if (signal.aborted) await lease.release() }
      }
      case 'close': {
        await (await leaseOf(command.handle, signal)).closeTab(signal)
        held.delete(command.handle)
        return undefined
      }
      case 'release': {
        const target = held.get(command.handle)
        held.delete(command.handle)
        return target?.lease.release()
      }
    }
  }, lifetime)

  return {
    async run(code: string, timeoutMs: number, signal: AbortSignal): Promise<ComputerRun> {
      clearTimeout(idle)
      try {
        const result = await repl.run(code, timeoutMs, signal)
        return guide ? { ...result, output: [{ text: COMPUTER_GUIDE }, ...result.output] } : result
      } finally {
        guide = false
        idle = setTimeout(() => void giveBack(), IDLE_MS)
        idle.unref()
      }
    },
    async reset() {
      repl.reset()
      await giveBack()
      held.clear()
    },
  }
}

// By the grant's lifetime, not by the connected client: a harness that reconnects finds its variables where they were.
const sessions = new WeakMap<AbortSignal, ComputerSession>()
export function computerSessionOf(context: GuguMcpContext, grant: AbortSignal): ComputerSession {
  let session = sessions.get(grant)
  if (!session) sessions.set(grant, session = createComputerSession(bindComputerTabs(context, grant), grant))
  return session
}
