import { edition } from '@gugu/edition/shared'
import { isOAuthCallback } from '../shared/oauth-callback'

/**
 * Links the OS opened. The page takes every one as soon as it runs (sign-in answers and invitations are for its sign-in
 * screen), and the signed-in page opens the rest: those wait here until it asks, through a reload, a sign-in and a
 * restart of the app (desktop-relaunch.ts).
 */
export class OpenedLinkMailbox {
  private arrived: string[] = []
  private toOpen: string[] = []
  constructor(private readonly notify: () => void) {}
  push(url: string): void {
    this.arrived.push(url)
    if (!isOAuthCallback(url) && !edition.isAccountLink(url)) this.toOpen.push(url)
    this.notify()
  }
  take(): string[] { return this.arrived.splice(0) }
  takeToOpen(): string[] { return this.toOpen.splice(0) }
  unopened(): readonly string[] { return this.toOpen }
}
