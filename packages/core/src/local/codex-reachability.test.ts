import { describe, expect, it } from 'vitest'
import { chatgptReachable, routingFailureKind } from './codex-reachability.mjs'

const failed = Object.assign(new Error('workspace routing discovery failed'), { code: -32603 })

describe('routingFailureKind', () => {
  it.each([[false, 'unreachable'], [true, 'discovery-failed'], [null, null]] as const)('probe %s → %s', async (reached, kind) => {
    await expect(routingFailureKind(failed, async () => reached)).resolves.toBe(kind)
  })

  it('leaves other failures alone without probing', async () => {
    await expect(routingFailureKind(new Error('workspace routing discovery unauthorized (401)'), async () => { throw new Error('probed') })).resolves.toBeNull()
  })

  it('cannot tell through a SOCKS proxy', async () => {
    await expect(chatgptReachable({ ALL_PROXY: 'socks5://127.0.0.1:1' })).resolves.toBeNull()
  })

  it('is unreachable through a proxy that is not there', async () => {
    await expect(chatgptReachable({ HTTPS_PROXY: 'http://127.0.0.1:1' })).resolves.toBe(false)
  })
})
