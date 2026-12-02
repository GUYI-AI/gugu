import { beforeEach, describe, expect, it, vi } from 'vitest'
import { i18n } from '@/i18n'
import { authService } from '@/lib/auth'
import { observeLoginOtpFetch } from '@/lib/loginOtpTransport'

type OtpError = { status?: number; code?: string; message: string }
const signInWithOtp = vi.hoisted(() => vi.fn<({ email }: { email: string }) => Promise<{ error: OtpError }>>())
vi.mock('@/lib/supabase', () => ({ supabase: { auth: { signInWithOtp } } }))

function replyWith(error: OtpError, status: number, retryAfter?: string) {
  signInWithOtp.mockImplementationOnce(async ({ email }) => {
    const headers = retryAfter === undefined ? undefined : { 'Retry-After': retryAfter }
    await observeLoginOtpFetch('https://auth.example.invalid/auth/v1/otp', { body: JSON.stringify({ email }) },
      async () => new Response(null, { status, headers }))
    return { error }
  })
}

const email = 'member@example.invalid'
beforeEach(() => signInWithOtp.mockReset())

describe('OTP send failure presentation', () => {
  it('uses the localized unregistered address message for an explicit sign-in', async () => {
    replyWith({ status: 400, code: 'otp_disabled', message: 'Signups not allowed for otp' }, 400)
    const result = await authService.requestLoginOtp(email, { kind: 'login' })
    expect(signInWithOtp).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      email,
      options: expect.objectContaining({ shouldCreateUser: false }),
    }))
    expect(result).toEqual({
      success: false, status: 400, code: 'otp_disabled',
      error: i18n.t('auth.signup.notRegistered', { ns: 'main' }),
    })
  })

  it.each([
    { message: 'Try again after 17 seconds', retryAfter: '0', wait: 1 },
    { message: 'Try again after 17 seconds', retryAfter: undefined, wait: 17 },
    { message: 'Too many requests', retryAfter: undefined, wait: 30 },
  ])('honors the response status and uses a $wait second resend delay', async ({ message, retryAfter, wait }) => {
    replyWith({ status: 400, code: 'over_email_send_rate_limit', message }, 429, retryAfter)
    expect(await authService.requestLoginOtp(email)).toMatchObject({
      success: false, status: 429, code: 'over_email_send_rate_limit', retryAfterSeconds: wait,
    })
  })

  it('preserves the server consent requirement and gives its dedicated message', async () => {
    replyWith({ code: 'unknown', message: 'GG-HK-CONSENT' }, 400)
    expect(await authService.requestLoginOtp(email, {
      kind: 'signup',
      consent: { document_version: 'hk-signup-v1-en', accepted_at: '2026-07-02T00:00:00.000Z' },
    })).toEqual({
      success: false, status: 400, code: 'unknown', reason: 'signup_consent_required',
      error: i18n.t('auth.signup.consentRequired', { ns: 'main' }),
    })
  })
})
