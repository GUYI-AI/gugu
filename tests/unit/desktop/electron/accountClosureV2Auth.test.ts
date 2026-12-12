import { describe, expect, it } from 'vitest'
import { closureV2Auth } from '../../../../apps/desktop/electron/account-closure/v2-auth'

const userId = 'owner'
const sessionId = '01234567-89ab-cdef-0123-456789abcdef'
const claims = { sub: userId, role: 'authenticated', session_id: sessionId }
const localToken = (value: unknown) => `fixture.${Buffer.from(JSON.stringify(value)).toString('base64url')}.fixture`

describe('native account closure auth', () => {
  it('distinguishes startup from a signed-out or lost session', () => {
    expect(closureV2Auth(undefined)).toBeUndefined()
    expect(closureV2Auth(null)).toBeNull()
    expect(closureV2Auth('lost')).toBeNull()
  })

  it('returns the bound session for the current native account', () => {
    const accessToken = localToken(claims)
    expect(closureV2Auth({ userId, accessToken })).toEqual({ ownerId: userId, sessionId, accessToken })
  })

  it.each([{ sub: 'other' }, { role: 'anon' }, { session_id: undefined }])('refuses mismatched or incomplete claims', (patch) => {
    expect(() => closureV2Auth({ userId, accessToken: localToken({ ...claims, ...patch }) })).toThrow('unauthorized')
  })
})
