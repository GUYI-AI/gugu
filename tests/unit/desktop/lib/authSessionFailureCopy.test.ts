import { AuthApiError, AuthSessionMissingError } from '@supabase/supabase-js'
import { describe, expect, it } from 'vitest'
import { applyLocalePreference } from '../../../../apps/desktop/src/i18n/runtime'
import { messageForUser } from '../../../../apps/desktop/src/lib/userFacingError'
import { userVisibleAuthError } from '../../../../apps/desktop/src/lib/authErrors'

describe('shared login/session failure copy', () => {
  it('preserves Agent session failures and JWT text from unrelated sources at the general boundary', () => {
    for (const error of [{ code: 'session_not_found', message: '这台机器上没有这条会话' }, { code: 'session_not_found', startupReason: 'session_not_found', message: 'Session startup failed' }, new Error('JWT expired'), new Error('No suitable key or wrong key type'), { code: 'bad_jwt', message: 'Model relay JWT expired' }]) {
      expect(messageForUser(error)).toBe(error.message)
    }
    expect(userVisibleAuthError(new Error('JWT expired'))).toBe('登录已失效，请重新登录。')
    expect(userVisibleAuthError('No suitable key or wrong key type')).toBe('无法确认当前登录，请重试或退出后重新登录。')
    expect(messageForUser(new AuthSessionMissingError())).toBe('登录已失效，请重新登录。')
  })

  it.each([
    [new AuthApiError('JWT expired', 401, 'bad_jwt'), '登录已失效，请重新登录。'],
    [new AuthApiError('Invalid Refresh Token', 400, 'refresh_token_not_found'), '登录已失效，请重新登录。'],
    [new AuthApiError('Already used', 400, 'refresh_token_already_used'), '登录已失效，请重新登录。'],
    [{ code: 'PGRST301', message: 'No suitable key or wrong key type' }, '无法确认当前登录，请重试或退出后重新登录。'],
    [{ code: 'auth_check_failed', message: 'Cannot verify the current native login' }, '无法确认当前登录，请重试或退出后重新登录。'],
    [{ code: 'auth_check_failed', message: 'private native cause' }, '无法确认当前登录，请重试或退出后重新登录。'],
    [{ code: 'AUTH_RETIREMENT_FAILED' }, '无法更新本机登录状态，请重试。'],
    [{ code: 'auth_storage_invalid', message: 'Persisted auth session changed before cleanup' }, '无法更新本机登录状态，请重试。'],
  ])('maps the same failure at both UI entry points: %j', (error, expected) => {
    expect(messageForUser(error)).toBe(expected)
    expect(userVisibleAuthError(error)).toBe(expected)
  })

  it('preserves disabled and missing-account errors rather than suggesting another sign-in', () => {
    for (const code of ['user_banned', 'user_not_found']) {
      const error = new AuthApiError('Account unavailable: ' + code, 403, code)
      expect(messageForUser(error)).toBe(error.message)
      expect(userVisibleAuthError(error)).toBe(error.message)
    }
  })

  it('keeps OTP rejection, network and unrelated failures distinct', () => {
    expect(userVisibleAuthError({ code: 'otp_expired', message: 'Token has expired or is invalid' })).toBe('验证码已过期或无效，请重新获取验证码')
    expect(userVisibleAuthError(new TypeError('Failed to fetch'))).toBe('网络连接失败，请检查网络后重试。')
    expect(messageForUser(new Error('File could not be opened'))).toBe('File could not be opened')
  })

  it('uses the current locale without retaining a previous translated error', () => {
    applyLocalePreference('en-US', false)
    expect(messageForUser(new AuthApiError('JWT expired', 401, 'bad_jwt'))).toBe('Your sign-in has expired. Please sign in again.')
    expect(userVisibleAuthError(new Error('No suitable key or wrong key type'))).toBe('Your sign-in could not be verified. Try again, or sign out and sign in again.')
    applyLocalePreference('zh-CN', false)
    expect(messageForUser(new AuthApiError('JWT expired', 401, 'bad_jwt'))).toBe('登录已失效，请重新登录。')
  })
})
