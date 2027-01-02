import { describe, expect, it, vi } from 'vitest'
import { createAccountAuth } from '../../../../apps/desktop/electron/foundation/account'
import { createRefreshingRuntimeAuthProvider } from '../../../../packages/core/src/cloud/runtimeAuthProvider'

const jwt = (exp: number) => `x.${Buffer.from(JSON.stringify({ sub: 'owner', exp })).toString('base64url')}.y`
const tokens = () => new Response(JSON.stringify({ access_token: jwt(9_000), refresh_token: 'next' }), { status: 200 })
const provider = (fetchImpl: () => Promise<Response>) => createRefreshingRuntimeAuthProvider({
  supabaseUrl: 'https://backend.example', anonKey: 'anon', accessToken: jwt(1), refreshToken: 'first', now: () => 1_000, fetchImpl,
})

describe('retryNow', () => {
  it('ends the holdoff left by a failed refresh', async () => {
    const fetchImpl = vi.fn(async () => tokens()).mockRejectedValueOnce(new Error('ECONNRESET'))
    const auth = provider(fetchImpl)
    await expect(auth.getAuth()).rejects.toThrow('ECONNRESET')
    await expect(auth.getAuth()).rejects.toThrow('backing off')
    auth.retryNow!()
    await expect(auth.getAuth()).resolves.toMatchObject({ refreshToken: 'next' })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('reaches the sign-in through the account wrapper the server adopts', async () => {
    const fetchImpl = vi.fn(async () => tokens()).mockRejectedValueOnce(new Error('ECONNRESET'))
    const account = createAccountAuth({
      provider: () => null, adopt: () => {}, createProvider: () => { throw new Error('unused') },
      pushedAuth: () => undefined as never, anotherAccount: () => false,
    })
    const auth = account.adoptSource(provider(fetchImpl))
    await expect(auth.getAuth()).rejects.toThrow('ECONNRESET')
    auth.retryNow!()
    await expect(auth.getAuth()).resolves.toMatchObject({ refreshToken: 'next' })
  })

  it('does not let a refresh already in flight hold off the next one, and never runs two at once', async () => {
    let fail!: (error: Error) => void
    const fetchImpl = vi.fn(async () => tokens())
      .mockImplementationOnce(() => new Promise<Response>((_, reject) => { fail = reject }))
    const auth = provider(fetchImpl)
    const old = auth.getAuth()
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1))
    auth.retryNow!()
    const after = auth.getAuth()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    fail(new Error('socket destroyed'))
    await expect(old).rejects.toThrow('socket destroyed')
    await expect(after).resolves.toMatchObject({ refreshToken: 'next' })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })
})
