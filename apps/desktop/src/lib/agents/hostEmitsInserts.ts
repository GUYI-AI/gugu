import { compareExtensionVersions } from '@/session/shared/extensions/manifest'
import { semverCore } from '@/session/shared/extensions/market'

/** The first release whose host draws every message it holds in the session's timeline (#5882). */
const INSERTS_SINCE = '0.3.27'

/**
 * @@@host-emits-inserts — whether this session's host draws the messages it holds (queued, on their way, failed, unknown)
 * in the session's timeline, each carrying its delivery (#5882). Asked here alone, by every page.
 * - It does: the timeline is their one writer; the page draws no copy of a host row.
 * - It does not: the page draws the failed, unknown and on-their-way rows from the host's life rows (`hostRowPrompts`).
 * Only ACP timelines draw them (#5887). This computer's host is this build. Another computer's says its version when its
 * link opens (its hello, the first frame, before anything else that link carries); one not known yet counts as not
 * drawing them: a row drawn from life rather than a failed one nobody sees.
 * Delete the version branch once the oldest supported host is 0.3.27 or later: then only the runtime decides.
 * Only x.y.z is read: a 0.3.27 Beta built before #5882 counts as drawing them (a few hours of Beta hosts).
 */
export function hostEmitsInserts(runtime: 'acp' | 'pty' | 'unknown' | null | undefined, host: { local: true } | { appVersion: string | null }): boolean {
  if (runtime !== 'acp') return false
  if ('local' in host) return true
  const core = host.appVersion ? semverCore(host.appVersion) : null
  return core !== null && compareExtensionVersions(core, INSERTS_SINCE) >= 0
}
