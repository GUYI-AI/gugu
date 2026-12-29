import { parseReferralLink } from '@gugu/core/shared/referralLink'
import { edition } from '@gugu/edition/shared'
import { isOAuthCallback } from './oauth-callback'

/** The OS has one URL stream. Keep login callbacks separate from post-login navigation without
 * adding another appUrlOpen listener or losing a cold launch while the account is restoring.
 * Watchers see every link as it arrives (before and after sign-in); links that arrive before the
 * first watcher are kept, like a cold launch, for everyone who starts watching in that same turn. */
export class OpenedLinkInbox {
  /** retainNavigation=false: the host keeps navigation links until they are opened (desktop main), so they are not kept here. */
  constructor(private readonly retainNavigation = true) {}
  private readonly pending = { auth: [] as string[], navigation: [] as string[], watch: [] as string[] }
  private readonly listeners = { auth: new Set<(url: string) => void>(), navigation: new Set<(url: string) => void>() }
  private readonly watchers = new Set<(url: string) => void>()
  push(url: string): void {
    if (!this.watchers.size) this.pending.watch.push(url)
    else for (const watcher of this.watchers) watcher(url)
    const kind = isOAuthCallback(url) ? 'auth' : 'navigation'
    // As on the desktop (electron/opened-link-mailbox.ts): an account link is its watcher's alone. ❌ Also keeping it for
    // after sign-in: an invitation accepted on the sign-in screen was opened again and answered as no longer valid.
    // A referral link too (watchReferralLinks keeps it for the referral field): nothing opens it.
    if (kind === 'navigation' && (!this.retainNavigation || edition.isAccountLink(url) || parseReferralLink(url))) return
    const listeners = this.listeners[kind]
    if (!listeners.size) this.pending[kind].push(url)
    else for (const listener of listeners) listener(url)
  }
  clear(kind: 'auth' | 'navigation'): void { this.pending[kind].length = 0 }
  subscribe(kind: 'auth' | 'navigation', listener: (url: string) => void): () => void {
    this.listeners[kind].add(listener)
    for (const url of this.pending[kind].splice(0)) listener(url)
    return () => { this.listeners[kind].delete(listener) }
  }
  watch(listener: (url: string) => void): () => void {
    this.watchers.add(listener)
    for (const url of this.pending.watch) listener(url)
    // The App's watchers mount together (the referral field's, the edition's): taking these away from the first one
    // left the others without a link that was there before any of them.
    if (this.pending.watch.length) queueMicrotask(() => { this.pending.watch.length = 0 })
    return () => { this.watchers.delete(listener) }
  }
}
