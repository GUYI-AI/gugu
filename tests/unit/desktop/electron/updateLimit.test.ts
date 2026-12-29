// @@@client-limit: which feed a desktop update check reads when the server supports clients only up to some version.
import { describe, expect, it, vi } from 'vitest'
import { createClientLimit } from '../../../../apps/desktop/electron/update-limit'
import { updateFeedOptions } from '../../../../apps/desktop/electron/updateFeeds'

function rig(options: { installed?: string; channel?: 'stable' | 'beta'; platform?: NodeJS.Platform; newest?: string } = {}) {
  const server = { limit: null as string | null }
  const platform = options.platform ?? 'darwin'
  const fetch = vi.fn(async (_url: string) => new Response(`version: ${options.newest ?? '0.3.35'}\nfiles: []\n`))
  const limit = createClientLimit({
    channel: options.channel ?? 'stable', platform, installed: () => options.installed ?? '0.3.30',
    read: async () => server.limit, fetch,
  })
  return { server, limit, fetch, usual: updateFeedOptions(options.channel ?? 'stable', platform) }
}

describe('the desktop update feed under a server limit', () => {
  it('is the channel feed while the server names no limit', async () => {
    const { limit, fetch, usual } = rig()
    expect(await limit.feed()).toEqual(usual)
    expect(limit.holds('9.9.9')).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([
    ['darwin', 'mac', 'nextmind-mac.yml'],
    ['win32', 'windows', 'latest.yml'],
    ['linux', 'linux', 'latest-linux.yml'],
  ] as const)('is the supported release’s own directory on %s when the channel is past it', async (platform, directory, manifest) => {
    const { server, limit, fetch, usual } = rig({ platform })
    server.limit = '0.3.32'
    const feed = await limit.feed()
    expect(fetch.mock.calls[0]![0]).toBe(usual!.url + manifest)
    expect(feed).toEqual({ ...usual, url: `https://download.gugu.nextmind.space/releases/${directory}/0.3.32/` })
    expect(limit.holds('0.3.32')).toBe(false)
    expect(limit.holds('0.3.33')).toBe(true)
  })

  it('stays the channel feed when the channel is not past the limit, as after a release was withdrawn', async () => {
    const { server, limit, usual } = rig({ newest: '0.3.31' })
    server.limit = '0.3.32'
    expect(await limit.feed()).toEqual(usual)
  })

  it('holds a client at or past the limit, without asking for a release it will not take, until the server moves', async () => {
    const { server, limit, fetch, usual } = rig({ installed: '0.3.33' })
    server.limit = '0.3.31'
    expect(await limit.feed()).toEqual(usual)
    expect(fetch).not.toHaveBeenCalled()
    expect(limit.holds('0.3.35')).toBe(true)
    expect(limit.nothingNewerKey('0.3.35')).toBe('about.updateHeldByServer')
    expect(limit.nothingNewerKey('0.3.33')).toBe('about.updateUpToDate')
    server.limit = '0.3.35'
    await limit.feed()
    expect(limit.holds('0.3.35')).toBe(false)
  })

  it('does not ask for the Beta channel', async () => {
    const { server, limit, usual } = rig({ channel: 'beta', installed: '0.3.30-beta.1.1' })
    server.limit = '0.3.31'
    expect(await limit.feed()).toEqual(usual)
    expect(limit.holds('0.3.33-beta.2.1')).toBe(false)
  })
})
