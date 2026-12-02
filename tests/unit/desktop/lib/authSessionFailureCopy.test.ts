import { describe, expect, it } from 'vitest'
import { applyLocalePreference } from '../../../../apps/desktop/src/i18n/runtime'
import { messageForUser } from '../../../../apps/desktop/src/lib/userFacingError'
import { userVisibleAuthError } from '../../../../apps/desktop/src/lib/authErrors'

describe('shared login/session failure copy', () => {
  it.each([
    [new Error('JWT expired'), '登录已失效，请重新登录。'],
    [{ code: 'refresh_token_not_found', message: 'Invalid Refresh Token' }, '登录已失效，请重新登录。'],
    [{ code: 'refresh_token_already_used' }, '登录已失效，请重新登录。'],
    ['No suitable key or wrong key type', '无法确认当前登录，请重试或退出后重新登录。'],
    [new Error('Cannot verify the current native login'), '无法确认当前登录，请重试或退出后重新登录。'],
    [{ code: 'auth_check_failed', message: 'private native cause' }, '无法确认当前登录，请重试或退出后重新登录。'],
    [{ code: 'AUTH_RETIREMENT_FAILED' }, '无法更新本机登录状态，请重试。'],
    [new Error('Persisted auth session changed before cleanup'), '无法更新本机登录状态，请重试。'],
  ])('maps the same failure at both UI entry points: %j', (error, expected) => {
    expect(messageForUser(error)).toBe(expected)
    expect(userVisibleAuthError(error)).toBe(expected)
  })

  it('keeps OTP rejection, network and unrelated failures distinct', () => {
    expect(userVisibleAuthError({ code: 'otp_expired', message: 'Token has expired or is invalid' })).toBe('验证码已过期或无效，请重新获取验证码')
    expect(userVisibleAuthError(new TypeError('Failed to fetch'))).toBe('网络连接失败，请检查网络后重试。')
    expect(messageForUser(new Error('File could not be opened'))).toBe('File could not be opened')
  })

  it('uses the current locale without retaining a previous translated error', () => {
    applyLocalePreference('en-US', false)
    expect(messageForUser(new Error('JWT expired'))).toBe('Your sign-in has expired. Please sign in again.')
    expect(userVisibleAuthError(new Error('No suitable key or wrong key type'))).toBe('Your sign-in could not be verified. Try again, or sign out and sign in again.')
    applyLocalePreference('zh-CN', false)
    expect(messageForUser(new Error('JWT expired'))).toBe('登录已失效，请重新登录。')
  })
})
