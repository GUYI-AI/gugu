// @@@client-limit - which feed an update check reads when the server names the newest client it supports
// (shared/update-policy.ts). The limit is asked anew on every check and lives only until the next one.
import { beyondClientLimit, channelHasClientLimit, nothingNewerKey, releaseToFollow, type UpdateChannel } from '../shared/update-policy'
import { releaseFeedOptions, updateFeedOptions, updateManifestUrl } from './updateFeeds'

export function createClientLimit(deps: {
  channel: UpdateChannel
  platform: NodeJS.Platform
  installed: () => string
  /** The server's answer now; null when it names no limit or cannot be asked. */
  read: () => Promise<string | null>
  fetch: (url: string, init: RequestInit) => Promise<Response>
}) {
  let limit: string | null = null

  async function newestOnFeed(url: string): Promise<string> {
    const response = await deps.fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(15_000) })
    if (!response.ok) throw new Error(`Update manifest answered HTTP ${response.status}: ${url}`)
    const version = /^version:\s*['"]?([^\s'"]+)/m.exec(await response.text())?.[1]
    if (!version) throw new Error(`Update manifest names no version: ${url}`)
    return version
  }

  return {
    /** Asks the server, then says which feed this check reads; null when the channel has none. */
    async feed() {
      const usual = updateFeedOptions(deps.channel, deps.platform)
      limit = channelHasClientLimit(deps.channel) ? await deps.read() : null
      // At or past the limit nothing newer is wanted, so the usual feed serves to tell that it is held.
      if (!usual || limit === null || !beyondClientLimit(limit, deps.installed())) return usual
      const release = releaseToFollow(deps.installed(), await newestOnFeed(updateManifestUrl(usual, deps.platform)), limit)
      return release === null ? usual : releaseFeedOptions(deps.platform, release)
    },
    /** Whether the last answer holds `version` back. */
    holds: (version: string) => beyondClientLimit(version, limit),
    nothingNewerKey: (latest: string) => nothingNewerKey(deps.installed(), latest, limit),
  }
}
