// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest'
import { i18n } from '@/i18n'
import { authService } from './auth'
import { supabase } from './supabase'

const refuse = (status: number, code: string, message: string) =>
  vi.spyOn(supabase.auth, 'signInWithOtp').mockResolvedValue({
    data: { user: null, session: null },
    error: { name: 'AuthApiError', status, code, message } as never,
  })

describe('a server that takes no new accounts', () => {
  it('says so when sign-up is turned off', async () => {
    refuse(422, 'signup_disabled', 'Signups not allowed for this instance')
    const result = await authService.requestLoginOtp('closed@example.com')
    expect(result).toMatchObject({ success: false, reason: 'signup_refused' })
    expect(result.error).toBe(i18n.t('auth.signupClosed', { ns: 'main' }))
  })

  it("shows the sign-up hook's own words", async () => {
    refuse(403, 'unknown', 'Company addresses only.')
    const result = await authService.requestLoginOtp('hook@example.com')
    expect(result).toMatchObject({ success: false, reason: 'signup_refused', error: 'Company addresses only.' })
  })

  it('leaves a rate limit as it was, a code may already be out', async () => {
    refuse(429, 'over_email_send_rate_limit', 'Email rate limit exceeded')
    const result = await authService.requestLoginOtp('often@example.com')
    expect(result.reason).toBeUndefined()
  })
})
