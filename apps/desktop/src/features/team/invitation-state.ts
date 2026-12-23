import { parseTeamInvitationLink, isTeamInvitationLink, type TeamInvitationLink } from '../../../edition-team/wire/team-invitation-link'

type WatchLinks = (receive: (raw: string) => void, overflow: () => void) => (() => void) | undefined

/** Capability and region stay together in memory; snapshots contain neither the token nor raw URL. */
export function createTeamInvitationInbox(watch: WatchLinks) {
  let link: TeamInvitationLink | null = null
  let snapshot = { version: 0, pending: false, invalid: false, errorCode: null as 'invalid_request' | null }
  const listeners = new Set<() => void>()
  function publish(invalid = false) {
    snapshot = { version: snapshot.version + 1, pending: link !== null, invalid, errorCode: invalid ? 'invalid_request' : null }
    for (const listener of listeners) listener()
  }
  /** One link, opened (the watcher in `start`) or pasted: the one parse for both. False: no invitation link, nothing changes. */
  function receive(raw: string): boolean {
    if (!isTeamInvitationLink(raw)) return false
    const next = parseTeamInvitationLink(raw)
    if (next && next.token === link?.token && next.region === link.region) return true
    link = next; publish(!next)
    return true
  }
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    getSnapshot: () => snapshot,
    readLink: () => link,
    clear() { link = null; publish() },
    receive,
    start() {
      return watch(raw => { receive(raw) }, () => { if (link) { link = null; publish(true) } }) ?? (() => {})
    },
  }
}
