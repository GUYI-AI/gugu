import { i18n } from '@/i18n'
import { supabase } from './supabase'
import { recordCnConsent } from './account/cnConsent'
import type { AuthResult, LoginOtpResult } from './auth'
import { isOtpRejectedError, userVisibleAuthError } from './authErrors'
import { runLoginOtpRequest } from './loginOtpTransport'
import { rendererLogger } from './log'

const log = rendererLogger('auth/phone')
const international = (digits: string) => `+86${digits}`
type Detail = { status?: number; code?: string; message?: string }

function waitText(seconds: number): string {
  if (seconds <= 60) return i18n.t('auth.phone.tooSoon', { ns: 'main', seconds })
  if (seconds < 3600) return i18n.t('auth.phone.limitMinutes', { ns: 'main', minutes: Math.ceil(seconds / 60) })
  return i18n.t('auth.phone.limitHours', { ns: 'main', hours: Math.ceil(seconds / 3600) })
}

/**
 * The backend's SMS hook answers with fixed codes in `message` (GoTrue gives them all the error_code `unknown`);
 * a banned account and GoTrue's own send interval are GoTrue's.
 */
function refusal(error: unknown): { error: string; retryAfterSeconds?: number } | undefined {
  const { status, code, message = '' } = (error ?? {}) as Detail
  if (code === 'user_banned') return { error: i18n.t('auth.phone.banned', { ns: 'main' }) }
  if (message.includes('phone_not_supported')) return { error: i18n.t('auth.phone.invalid', { ns: 'main' }) }
  if (message.includes('sms_unavailable')) return { error: i18n.t('auth.phone.smsUnavailable', { ns: 'main' }) }
  const wait = message.match(/sms_rate_limited:(\d+)/)?.[1]
    ?? (status === 429 ? message.match(/after\s+(\d+)\s+seconds?/i)?.[1] : undefined)
  return wait ? { error: waitText(Number(wait)), retryAfterSeconds: Number(wait) } : undefined
}

/** Sends a code by SMS. A number with no account gets one when the code is verified. */
export function requestPhoneOtp(digits: string): Promise<LoginOtpResult> {
  const phone = international(digits)
  return runLoginOtpRequest(phone, async () => {
    try {
      const { error } = await supabase.auth.signInWithOtp({ phone, options: { channel: 'sms' } })
      if (!error) return { success: true }
      return { success: false, ...(refusal(error) ?? { error: userVisibleAuthError(error, 'sendOtp') }) }
    } catch (error) {
      log.error({ error: error instanceof Error ? error.message : String(error) }, 'request SMS code failed')
      return { success: false, error: userVisibleAuthError(error, 'sendOtp') }
    }
  })
}

export async function verifyPhoneOtp(digits: string, token: string): Promise<AuthResult> {
  try {
    const { data, error } = await supabase.auth.verifyOtp({ phone: international(digits), token, type: 'sms' })
    if (error) {
      // GoTrue answers a mistyped code and an expired one alike.
      if (isOtpRejectedError(error)) return { success: false, error: i18n.t('auth.phone.codeRejected', { ns: 'main' }) }
      return { success: false, error: refusal(error)?.error ?? userVisibleAuthError(error) }
    }
    if (!data.session) return { success: false, error: i18n.t('auth.verifyFailed', { ns: 'main' }) }
    // The box ticked on this page goes to the account the code opened.
    recordCnConsent(data.session.user).catch((error: unknown) => log.warn({ error: String(error) }, 'agreement was not saved to the account'))
    return { success: true, userId: data.user?.id, session: data.session }
  } catch (error) {
    log.error({ error: error instanceof Error ? error.message : String(error) }, 'verify SMS code failed')
    return { success: false, error: userVisibleAuthError(error) }
  }
}
