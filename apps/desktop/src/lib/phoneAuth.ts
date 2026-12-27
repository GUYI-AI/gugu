import { i18n } from '@/i18n'
import { supabase } from './supabase'
import type { AuthResult, LoginOtpResult } from './auth'
import { isOtpRejectedError, userVisibleAuthError } from './authErrors'
import { runLoginOtpRequest } from './loginOtpTransport'
import { rendererLogger } from './log'
import { internationalPhone } from './phoneNumber'

const log = rendererLogger('auth/phone')
type Detail = { status?: number; code?: string; message?: string }

function waitText(seconds: number): string {
  if (seconds <= 60) return i18n.t('auth.phone.tooSoon', { ns: 'main', seconds })
  if (seconds < 3600) return i18n.t('auth.phone.limitMinutes', { ns: 'main', minutes: Math.ceil(seconds / 60) })
  return i18n.t('auth.phone.limitHours', { ns: 'main', hours: Math.ceil(seconds / 3600) })
}

/**
 * The server's SMS hook answers with fixed words in `message` (Auth gives them all the error code `unknown`);
 * a suspended account and Auth's own send interval are Auth's.
 */
export function smsRefusal(error: unknown): { error: string; retryAfterSeconds?: number } | undefined {
  const { status, code, message = '' } = (error ?? {}) as Detail
  if (code === 'user_banned') return { error: i18n.t('auth.accountSuspended', { ns: 'main' }) }
  if (message.includes('phone_not_supported')) return { error: i18n.t('auth.phone.invalid', { ns: 'main' }) }
  if (message.includes('sms_unavailable')) return { error: i18n.t('auth.phone.smsUnavailable', { ns: 'main' }) }
  const wait = message.match(/sms_rate_limited:(\d+)/)?.[1]
    ?? (status === 429 ? message.match(/after\s+(\d+)\s+seconds?/i)?.[1] : undefined)
  return wait ? { error: waitText(Number(wait)), retryAfterSeconds: Number(wait) } : undefined
}

/** A text message the server would not send; `message` is already worded for the person. */
export class SmsRefused extends Error {}
/** For the calls that send a text message: its refusals get their own words, anything else is passed on. */
export function smsError(error: unknown): unknown {
  const refusal = smsRefusal(error)
  return refusal ? new SmsRefused(refusal.error) : error
}

/** Sends a code by SMS. A number with no account gets one when the code is verified. */
export function requestPhoneOtp(digits: string): Promise<LoginOtpResult> {
  const phone = internationalPhone(digits)
  return runLoginOtpRequest(phone, async () => {
    try {
      const { error } = await supabase.auth.signInWithOtp({ phone })
      if (!error) return { success: true }
      log.warn({ status: error.status, code: error.code }, 'request SMS code refused')
      return { success: false, ...(smsRefusal(error) ?? { error: userVisibleAuthError(error, 'sendOtp') }) }
    } catch (error) {
      log.error({ error: error instanceof Error ? error.message : String(error) }, 'request SMS code failed')
      return { success: false, error: userVisibleAuthError(error, 'sendOtp') }
    }
  })
}

export async function verifyPhoneOtp(digits: string, token: string): Promise<AuthResult> {
  try {
    const { data, error } = await supabase.auth.verifyOtp({ phone: internationalPhone(digits), token, type: 'sms' })
    if (error) {
      const otpRejected = isOtpRejectedError(error)
      return { success: false, otpRejected, error: smsRefusal(error)?.error ?? userVisibleAuthError(error) }
    }
    if (!data.session) return { success: false, error: i18n.t('auth.verifyFailed', { ns: 'main' }) }
    return { success: true, userId: data.user?.id, session: data.session }
  } catch (error) {
    log.error({ error: error instanceof Error ? error.message : String(error) }, 'verify SMS code failed')
    return { success: false, error: userVisibleAuthError(error) }
  }
}
