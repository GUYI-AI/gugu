import { expect, it } from 'vitest'
import { emailFromAccessToken } from '../../../../apps/desktop/electron/server/server-layout'

const token = (claims: object) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`

it('has no email for a phone account, whether the token carries none or the machine alias', () => {
  expect(emailFromAccessToken(token({ email: 'me@x.y' }))).toBe('me@x.y')
  expect(emailFromAccessToken(token({ email: 'u-1@machine.gugu.invalid' }))).toBeNull()
  expect(emailFromAccessToken(token({ email: '', phone: '8613800138000' }))).toBeNull()
})
