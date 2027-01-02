import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { parseComputerTabLink } from '@gugu/core/shared/ui/guguLink'
import { computerPageAction } from '../session/main/core/browser/computer-page-view'
import { bindComputerTabs } from './computer-tab-host'
import { createComputerRepl, type ComputerRun } from './computer-repl'
import { COMPUTER_GUIDE } from './computer-guide'
import { NATIVE_READ_ONLY, nativeWindow, openWindows, type ComputerUse } from './computer-native'
import type { GuguMcpContext } from '../acp-engine-utils'

const handle = z.string().uuid()
const address = z.string().min(1).max(16_384)
/** All a script can say to the host. Who is asking is the host's own knowledge, so no command has a place for it. */
const computerCommand = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('state') }).strict(),
  z.object({ kind: z.literal('tab'), link: address }).strict(),
  z.object({ kind: z.literal('open'), url: address }).strict(),
  z.object({ kind: z.literal('app'), app: z.union([z.object({ name: z.string().trim().min(1).max(500) }).strict(), z.object({ windowId: z.number().int().positive() }).strict()]) }).strict(),
  z.object({ kind: z.literal('act'), handle, action: computerPageAction }).strict(),
  z.object({ kind: z.literal('close'), handle }).strict(),
  z.object({ kind: z.literal('release'), handle }).strict(),
])

type Lease = Awaited<ReturnType<ReturnType<typeof bindComputerTabs>['borrow']>>
/** After a page is given back the old handle can inspect it again, but can never send another input. */
interface Held { link: string; lease: Lease; inspectOnly: boolean }
/** A chat's tab goes back soon: its other agents want it too. A tab of the session's own stays, and with it the picture people watch. */
const IDLE_MS = { chat: 60_000, session: 5 * 60_000 }

export type ComputerSession = ReturnType<typeof createComputerSession>

/** One session's computer: its script, and the pages the script holds. Ends with the session's grant. */
export function createComputerSession(tabs: ReturnType<typeof bindComputerTabs>, use: ComputerUse, lifetime: AbortSignal) {
  const held = new Map<string, Held>()
  const windows = new Map<string, Awaited<ReturnType<typeof nativeWindow>>>()
  let guided = false
  let guide = false
  let idle: NodeJS.Timeout[] = []
  const giveBack = async (only?: 'chat') => {
    const back = [...held.values()].filter(({ link }) => !only || parseComputerTabLink(link)?.kind === only)
    await Promise.allSettled(back.map(({ lease }) => lease.release()))
  }

  async function hold(link: string, signal: AbortSignal) {
    const known = [...held].find(([, target]) => target.link === link)
    const current = known && !known[1].lease.signal.aborted ? known : undefined
    const lease = current ? current[1].lease : await tabs.borrow(link, lifetime)
    if (signal.aborted) { await lease.release(); signal.throwIfAborted() }
    const id = current && !current[1].inspectOnly ? current[0] : randomUUID()
    if (known && known[0] !== id) held.delete(known[0])
    held.set(id, { link, lease, inspectOnly: false })
    return { handle: id, link, kind: lease.kind === 'browser' ? 'web' : lease.kind, title: lease.title }
  }

  async function leaseOf(id: string, signal: AbortSignal, reading = false): Promise<Lease> {
    const target = held.get(id)
    if (!target) throw new Error('That target was given back. Get it again with cua.getTab(link).')
    if (target.lease.signal.aborted) target.inspectOnly = true
    if (!reading && target.inspectOnly) {
      throw new Error('Control of that tab ended. Do not retry. Ask before resuming, then get the tab again and check its contents.')
    }
    if (target.lease.signal.aborted) {
      const lease = await tabs.borrow(target.link, lifetime)
      if (held.get(id) !== target || signal.aborted) {
        await lease.release()
        signal.throwIfAborted()
        throw new Error('That target was given back.')
      }
      target.lease = lease
    }
    return target.lease
  }

  const repl = createComputerRepl(async (asked, signal) => {
    const parsed = computerCommand.safeParse(asked)
    if (!parsed.success) throw new Error(parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; '))
    const command = parsed.data
    switch (command.kind) {
      case 'state': {
        if (!guided) guide = guided = true
        const [apps, open] = await Promise.all([openWindows(use, signal), tabs.list(signal)])
        return { apps, tabs: open, chrome: 'not connected' }
      }
      case 'tab': return hold(command.link, signal)
      case 'open': return hold(await tabs.open(command.url, signal), signal)
      case 'app': {
        const window = await nativeWindow(use, command.app, signal)
        const id = randomUUID()
        windows.set(id, window)
        return { handle: id, kind: window.kind, title: window.title }
      }
      case 'act': {
        const window = windows.get(command.handle)
        if (window) return window.act(command.action, signal)
        const lease = await leaseOf(command.handle, signal, command.action.kind === 'ax' || command.action.kind === 'picture')
        try { return await lease.act(command.action, signal) }
        // Stopped half way: a key or button may still be down, and giving the page back lets go of it.
        finally { if (signal.aborted) await lease.release() }
      }
      case 'close': {
        if (windows.has(command.handle)) throw new Error(NATIVE_READ_ONLY)
        await (await leaseOf(command.handle, signal)).closeTab(signal)
        held.delete(command.handle)
        return undefined
      }
      case 'release': {
        windows.delete(command.handle)
        const target = held.get(command.handle)
        held.delete(command.handle)
        return target?.lease.release()
      }
    }
  }, lifetime)

  return {
    async run(code: string, timeoutMs: number, signal: AbortSignal): Promise<ComputerRun> {
      idle.forEach(clearTimeout)
      try {
        const result = await repl.run(code, timeoutMs, signal)
        return guide ? { ...result, output: [{ text: COMPUTER_GUIDE }, ...result.output] } : result
      } finally {
        guide = false
        idle.forEach(clearTimeout)
        idle = [setTimeout(() => void giveBack('chat'), IDLE_MS.chat), setTimeout(() => void giveBack(), IDLE_MS.session)]
        idle.forEach(timer => timer.unref())
      }
    },
    async reset() {
      repl.reset()
      await giveBack()
      held.clear()
      windows.clear()
    },
  }
}

// By the grant's lifetime, not by the connected client: a harness that reconnects finds its variables where they were.
const sessions = new WeakMap<AbortSignal, ComputerSession>()
export function computerSessionOf(context: GuguMcpContext, use: ComputerUse, grant: AbortSignal): ComputerSession {
  let session = sessions.get(grant)
  if (!session) sessions.set(grant, session = createComputerSession(bindComputerTabs(context, grant), use, grant))
  return session
}
