import { describe, expect, it } from 'vitest'
import { i18n } from '@/i18n'
import { userVisibleAuthError } from './authErrors'

describe('userVisibleAuthError', () => {
  it('says the server cannot send mail when Supabase refuses the address for lack of SMTP', () => {
    const refused = { name: 'AuthApiError', status: 400, code: 'email_address_not_authorized', message: 'Email address not authorized' }
    expect(userVisibleAuthError(refused, 'sendOtp')).toBe(i18n.t('auth.emailNotAuthorized', { ns: 'main' }))
    expect(i18n.t('auth.emailNotAuthorized', { ns: 'main' })).toContain('SMTP')
  })

  it('says a suspended account is suspended, by the error code', () => {
    const banned = { name: 'AuthApiError', status: 403, code: 'user_banned', message: 'User is banned' }
    expect(userVisibleAuthError(banned)).toBe(i18n.t('auth.accountSuspended', { ns: 'main' }))
    expect(i18n.t('auth.accountSuspended', { ns: 'main' })).not.toBe('auth.accountSuspended')
  })
})
