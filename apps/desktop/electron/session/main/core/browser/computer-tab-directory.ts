import { anySignal } from '@gugu/core/shared/anySignal'
import { computerTabLink, parseComputerTabLink, type ComputerTabAddress } from '@gugu/core/shared/ui/guguLink'

/** The chats the caller is in, by id: what to call each. */
export type Chats = ReadonlyMap<string, string>
type Scope = Pick<ComputerTabAddress, 'kind' | 'id'>
type TabKind = 'browser' | 'app' | 'file'
export interface ComputerTab {
  address: ComputerTabAddress
  kind: TabKind
  title: string
  /** An App's page at a phone's width. */
  phone?: boolean
  /** Identity of the physical page, not necessarily the sidebar tab id. Never exposed in the list. */
  pageKey?: string
  /** Shown on another computer, or a file's: never a page to work from here. */
  closeOnly?: boolean
}
export interface ComputerTabCaller {
  sessionId: string
  actorId: string | null
  signal: AbortSignal
}
interface NativeLease<Action, Result> {
  /** Close the tab itself, as its own ✕ does. */
  closeTab(signal: AbortSignal): Promise<void>
  act(action: Action, signal: AbortSignal): Promise<Result>
  release(): void | Promise<void>
  onClose(close: () => void): () => void
}
interface Host<Action, Result> {
  ownChats(caller: ComputerTabCaller, signal: AbortSignal): Promise<Chats>
  readTabs(caller: ComputerTabCaller, chats: Chats, signal: AbortSignal): Promise<readonly ComputerTab[]>
  open(tab: ComputerTab, signal: AbortSignal): Promise<NativeLease<Action, Result>>
  /** Bring back the page of a browser tab that is not drawn now; wait for an App's that is still coming up. */
  wake(tab: ComputerTab, signal: AbortSignal): Promise<void>
}
const unavailable = () => new Error('That tab is not available')
const asleep = (tab: ComputerTab) => !tab.pageKey && !tab.closeOnly
function allowed(scope: Scope, caller: ComputerTabCaller, chats: Chats): boolean {
  return scope.kind === 'session' ? scope.id === caller.sessionId : chats.has(scope.id)
}

/** One host-wide directory, one exclusive lease per physical page; the native handle is never given to borrowers. */
export function createComputerTabDirectory<Action, Result>(host: Host<Action, Result>) {
  const leases = new Set<string>()
  const chatsFor = async (caller: ComputerTabCaller, signal: AbortSignal) => {
    signal.throwIfAborted()
    if (!caller.actorId) return new Map<string, string>()
    // Not known to be in is out: nothing of any chat is lent on a guess.
    try { return await host.ownChats(caller, signal) } catch (error) { throw new Error(`Your chats could not be checked just now, so none of their tabs can be used: ${error instanceof Error ? error.message : String(error)}`) }
  }
  const read = async (caller: ComputerTabCaller, chats: Chats, signal: AbortSignal) => {
    const byLink = new Map<string, ComputerTab | null>()
    for (const tab of await host.readTabs(caller, chats, signal)) {
      if (!allowed(tab.address, caller, chats)) continue
      const link = computerTabLink(tab.address)
      const former = byLink.get(link)
      if (!byLink.has(link)) byLink.set(link, tab)
      else if (former?.kind !== tab.kind || former.pageKey !== tab.pageKey) byLink.set(link, null)
    }
    signal.throwIfAborted()
    return byLink
  }

  return {
    async list(caller: ComputerTabCaller, request: AbortSignal) {
      const signal = anySignal([caller.signal, request])
      const chats = await chatsFor(caller, signal)
      const rows = await read(caller, chats, signal)
      return [...rows].flatMap(([link, tab]) => tab ? [{
        link, title: tab.title, kind: tab.kind === 'browser' ? 'web' : tab.kind, ...(tab.phone ? { width: 'phone' } : {}), where: tab.address.kind === 'session' ? 'yours' : chats.get(tab.address.id), canBorrow: asleep(tab) || !!tab.pageKey,
      }] : [])
    },
    async acquire(caller: ComputerTabCaller, link: string, request: AbortSignal) {
      const address = parseComputerTabLink(link)
      if (!address) throw unavailable()
      const requestLifetime = anySignal([caller.signal, request])
      const chat = address.kind === 'chat' ? address.id : null
      if (!chat && address.id !== caller.sessionId) throw unavailable()
      if (chat && !(await chatsFor(caller, requestLifetime)).has(chat)) throw unavailable()
      const find = async () => (await read(caller, new Map(chat ? [[chat, '']] : []), requestLifetime)).get(link)
      let tab = await find()
      if (tab && asleep(tab)) { await host.wake(tab, requestLifetime); tab = await find() }
      if (!tab) throw unavailable()
      // A tab without a page to work is still one to close.
      const pageKey = tab.pageKey ?? link
      if (leases.has(pageKey)) throw new Error('That tab is already in use')

      const lifetime = new AbortController()
      const borrowed = anySignal([lifetime.signal, requestLifetime])
      let off = () => {}
      let releasing: Promise<void> | undefined
      let opening: Promise<NativeLease<Action, Result>> | undefined
      function release() {
        lifetime.abort(unavailable())
        return releasing ??= Promise.resolve().then(async () => {
          const native = await opening?.catch(() => undefined)
          try { await native?.release() }
          finally { off(); borrowed.removeEventListener('abort', revoke); leases.delete(pageKey) }
        })
      }
      function revoke() { if (!lifetime.signal.aborted) void release().catch(() => {}) }
      leases.add(pageKey)
      borrowed.addEventListener('abort', revoke, { once: true })
      try {
        borrowed.throwIfAborted()
        // Resolution can wait for a renderer; do not grant a lease based on a membership read from before that wait.
        if (chat && !(await chatsFor(caller, borrowed)).has(chat)) throw unavailable()
        borrowed.throwIfAborted()
        opening = host.open(tab, borrowed)
        const held = await opening
        borrowed.throwIfAborted()
        off = held.onClose(revoke)
        borrowed.throwIfAborted()
        // Membership is asked again before every single action: one script's second click is not covered by its first.
        const guarded = async <T>(work: (signal: AbortSignal) => Promise<T>, call: AbortSignal): Promise<T> => {
          const signal = anySignal([borrowed, call])
          signal.throwIfAborted()
          if (chat) {
            const chats = await chatsFor(caller, signal).catch(async (error: unknown) => { await release(); throw error })
            if (!chats.has(chat)) { await release(); throw unavailable() }
          }
          signal.throwIfAborted()
          return work(signal)
        }
        return {
          signal: borrowed,
          release,
          kind: tab.kind, title: tab.title,
          act: (action: Action, call: AbortSignal) => guarded(signal => held.act(action, signal), call),
          // Its page going away takes the tab back, and is what was asked for: it does not cut the closing short.
          closeTab: (call: AbortSignal) => guarded(() => held.closeTab(anySignal([requestLifetime, call])), call),
        }
      } catch (error) {
        await release()
        throw error
      }
    },
  }
}
