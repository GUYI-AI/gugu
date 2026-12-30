// @@@client-limit: what a server says about the newest client it supports, asked anew on every update check.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readMaxClientVersion } from '../../../../packages/core/src/cloud/optionalServices'

const answer = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status })
const capabilities = (extra: object) => ({ release: '20261226179300', capabilities: [], ...extra })

afterEach(() => vi.unstubAllEnvs())
function server() {
  vi.stubEnv('GUGU_SUPABASE_URL', 'https://server.test')
  vi.stubEnv('GUGU_SUPABASE_ANON_KEY', 'anon')
}

describe('readMaxClientVersion', () => {
  it('asks every time, so an upgraded server is seen at the next check', async () => {
    server()
    const errors = vi.fn()
    let limit = '0.3.31'
    const ask = async () => new Response(JSON.stringify(capabilities({ max_client_version: limit })))
    expect(await readMaxClientVersion(errors, ask)).toBe('0.3.31')
    limit = '0.3.33'
    expect(await readMaxClientVersion(errors, ask)).toBe('0.3.33')
    expect(errors).not.toHaveBeenCalled()
  })

  it.each([
    ['names none', answer(capabilities({ max_client_version: null }))],
    ['has no such field', answer(capabilities({}))],
  ])('holds nothing back when the server %s', async (_, ask) => {
    server()
    const errors = vi.fn()
    expect(await readMaxClientVersion(errors, ask)).toBeNull()
    expect(errors).not.toHaveBeenCalled()
  })

  it.each([
    ['cannot be reached', async () => { throw new Error('ECONNREFUSED') }],
    ['refuses', answer({ message: 'no' }, 503)],
    ['answers something else', answer('<html>')],
    ['names a version that is none', answer(capabilities({ max_client_version: 'latest' }))],
  ])('holds nothing back and says so when the server %s', async (_, ask) => {
    server()
    const errors = vi.fn()
    expect(await readMaxClientVersion(errors, ask)).toBeNull()
    expect(errors).toHaveBeenCalledTimes(1)
  })
})
