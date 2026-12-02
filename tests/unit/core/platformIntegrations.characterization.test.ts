import { describe, expect, it, vi } from 'vitest'
import { createPlatformIntegrationsClient } from '@gugu/core/cloud/platformIntegrations'

const baseUrl = 'https://integration-fixture.invalid'
const provider = 'fixture/provider'
const root = baseUrl + '/integrations/fixture%2Fprovider'

function fixture() {
  const fetch = vi.fn<typeof globalThis.fetch>()
  const accessToken = vi.fn(async () => 'fixture-second').mockResolvedValueOnce('fixture-first')
  const client = createPlatformIntegrationsClient({ baseUrl, accessToken, anonKey: 'fixture-public', fetch })
  return { fetch, accessToken, client }
}

describe('platform integration transport and receipts', () => {
  it('uses current auth, encoded identifiers, and the original OAuth lifecycle methods', async () => {
    const { client, fetch, accessToken } = fixture()
    const attempt = { attemptId: 'fixture/id', expiresAt: 123, authorizationUrl: 'https://provider.invalid/auth' }
    fetch.mockResolvedValueOnce(Response.json(attempt))
      .mockResolvedValueOnce(Response.json({ state: 'failed', error: 'fixture failure', extra: true }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))

    await expect(client.beginOAuth!(provider)).resolves.toEqual(attempt)
    await expect(client.oauthStatus!(provider, attempt.attemptId)).resolves.toEqual({ state: 'failed', error: 'fixture failure' })
    await expect(client.cancelOAuth!(provider, attempt.attemptId)).resolves.toBeUndefined()

    expect(accessToken).toHaveBeenCalledTimes(3)
    expect(fetch.mock.calls.map(([url, init]) => [url, init?.method, init?.body])).toEqual([
      [root + '/oauth/start', 'POST', '{}'],
      [root + '/oauth/status?attemptId=fixture%2Fid', 'GET', undefined],
      [root + '/oauth/status?attemptId=fixture%2Fid', 'DELETE', undefined],
    ])
    expect(fetch.mock.calls[0]![1]?.headers).toEqual({
      Authorization: 'Bearer fixture-first', apikey: 'fixture-public', 'Content-Type': 'application/json',
    })
    expect(fetch.mock.calls[1]![1]?.headers).toEqual({ Authorization: 'Bearer fixture-second', apikey: 'fixture-public' })
  })

  it('rejects invalid OAuth response shapes and preserves service error codes', async () => {
    const { client, fetch } = fixture()
    fetch.mockResolvedValueOnce(Response.json({ attemptId: 'id', expiresAt: 123, authorizationUrl: 'http://provider.invalid' }))
      .mockResolvedValueOnce(Response.json({ state: 'unknown' }))
      .mockResolvedValueOnce(Response.json({ error: 'unavailable', message: 'temporary' }, { status: 503 }))

    await expect(client.beginOAuth!(provider)).rejects.toMatchObject({ status: 200, code: 'bad_response' })
    await expect(client.oauthStatus!(provider, 'id')).rejects.toMatchObject({ status: 200, code: 'bad_response' })
    await expect(client.list()).rejects.toMatchObject({ status: 503, code: 'unavailable', message: 'temporary' })
  })

  it('keeps manual save and migration distinct and omits disconnected rows from accounts', async () => {
    const { client, fetch } = fixture()
    fetch.mockResolvedValueOnce(Response.json({ connected: true, updatedAt: ' 2026-01-01 ', checkedAt: '' }))
      .mockResolvedValueOnce(Response.json({ connected: true }))
      .mockResolvedValueOnce(Response.json({ providers: [{ provider, accounts: [
        { accountId: 'current', state: 'reconnect', disconnectedAt: null, checkedAt: '2026-01-02' },
        { accountId: 'prior', state: 'not_connected', disconnectedAt: '2026-01-03' },
      ] }] }))

    const fields = { key: 'fixture-value' }
    await expect(client.saveCredential(provider, fields, { connect: 'manual' }))
      .resolves.toEqual({ connected: true, updatedAt: '2026-01-01', checkedAt: null })
    await expect(client.saveCredential(provider, fields, { migration: { savedAt: null } }))
      .resolves.toEqual({ connected: true, updatedAt: null, checkedAt: null })
    await expect(client.list()).resolves.toEqual([{
      provider, disconnectedAt: { prior: '2026-01-03' },
      accounts: [{ accountId: 'current', connected: false, state: 'reconnect', updatedAt: null, checkedAt: '2026-01-02' }],
    }])
    expect(fetch.mock.calls.slice(0, 2).map(([url, init]) => [url, init?.body])).toEqual([
      [root + '/credential', JSON.stringify({ fields, connect: 'manual' })],
      [root + '/credential', JSON.stringify({ fields, migration: { savedAt: null } })],
    ])
  })

  it('preserves caller cancellation and classifies the caller’s timeout as a network failure', async () => {
    const { client, fetch } = fixture()
    const cancelled = new AbortController()
    const timedOut = new AbortController()
    const reason = new Error('fixture cancellation')
    const timeout = new DOMException('fixture timeout', 'TimeoutError')
    cancelled.abort(reason)
    timedOut.abort(timeout)
    fetch.mockRejectedValueOnce(reason).mockRejectedValueOnce(timeout)

    await expect(client.list(cancelled.signal)).rejects.toBe(reason)
    await expect(client.list(timedOut.signal)).rejects.toMatchObject({
      status: 0, code: 'network', message: 'GET /integrations got no answer in time',
    })
  })
})

describe('platform forwarding classification', () => {
  it.each([
    { status: 400, code: 'invalid_request', name: 'PlatformForwarderRefusedError', reason: 'invalid_request' },
    { status: 413, code: 'too_large', name: 'PlatformForwarderRefusedError', reason: 'too_large' },
    { status: 429, code: 'too_many_streams', name: 'PlatformForwarderBusyError', reason: 'too_many_streams', retry: 7 },
    { status: 408, code: 'request_timeout', name: 'PlatformForwarderBusyError', reason: 'request_timeout', retry: 7 },
    { status: 502, code: 'upstream_unavailable', name: 'PlatformProviderUnavailableError' },
    { status: 404, code: 'not_connected', name: 'PlatformIntegrationNotConnectedError' },
    { status: 409, code: 'credential_rejected', name: 'PlatformCredentialRejectedError' },
  ])('classifies $status $code without conflating reconnect and retry', async ({ status, code, name, reason, retry }) => {
    const { client, fetch } = fixture()
    const onNotConnected = vi.fn()
    const onCredentialRejected = vi.fn()
    const endpoint = await client.mcpEndpoint(provider, { onNotConnected, onCredentialRejected })
    fetch.mockResolvedValueOnce(Response.json({ error: code }, { status, headers: { 'retry-after': '7' } }))

    await expect(endpoint.fetch(endpoint.url)).rejects.toMatchObject({
      name, provider, ...(reason && { reason }), ...(retry && { retryAfterSeconds: retry }),
    })
    expect(onNotConnected).toHaveBeenCalledTimes(code === 'not_connected' ? 1 : 0)
    expect(onCredentialRejected).toHaveBeenCalledTimes(code === 'credential_rejected' ? 1 : 0)
  })

  it('returns an unrecognized response intact and leaves its body readable', async () => {
    const { client, fetch } = fixture()
    const endpoint = await client.mcpEndpoint(provider)
    const raw = { error: 'different_receipt' }
    const response = Response.json(raw, { status: 409 })
    fetch.mockResolvedValueOnce(response)

    const delivered = await endpoint.fetch(endpoint.url)
    expect(delivered).toBe(response)
    await expect(delivered.json()).resolves.toEqual(raw)
  })
})
