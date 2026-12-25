import { dbPayload } from '@gugu/core/cloud/supabase'
import type { Session, User } from '@supabase/supabase-js'
import { dataClient, identityDb, supabase } from './supabase'
import { isOtpRejectedError, userVisibleAuthError } from './authErrors'
import { rendererLogger } from './log'
import { i18n } from '@/i18n'
import { readDisplayIdentities } from './identityReadAdapter'
import { messageForUser } from './account/userFacingError'
import { CN_BUILD } from '@gugu/core/shared/region'
import { loginOtpRequestKey, runLoginOtpRequest, type LoginOtpIntent, type LoginOtpMetadata } from './loginOtpTransport'
import { signupConsentRequired, validSignupConsent } from './signupConsent'
import { edition } from '@gugu/edition/shared'
import { accountEmail } from '@gugu/core/shared/accountEmail'

const authLog = rendererLogger('auth/otp')

interface AuthUser {
  id: string
  accountKind?: string
  gugu_number?: number | null
  email: string
  nickname: string
  avatarUrl?: string
  bio?: string | null
  onboardedAt?: string | null
}

export interface AuthResult {
  success: boolean
  userId?: string
  session?: Session
  error?: string
  /** verifyLoginOtp only: the server refused the code itself (wrong or expired — GoTrue does not say which). */
  otpRejected?: boolean
}

export type LoginOtpResult = AuthResult & { status?: number; code?: string; retryAfterSeconds?: number; reason?: 'signup_consent_required' | 'signup_refused' }
/** The server takes no new account for this address: sign-up is off, or its sign-up hook turned it away. No code was
 *  sent. A hook's words are the administrator's own, shown as written. */
function signupRefusal(detail: { code?: string; message?: string } | undefined, status: number | undefined): string | undefined {
  if (detail?.code === 'signup_disabled') return i18n.t('auth.signupClosed', { ns: 'main' })
  // GoTrue reports a hook's error with no code of its own.
  const fromHook = detail?.code === 'unknown' && status !== undefined && status >= 400 && status < 500 && status !== 429
  return fromHook ? detail.message : undefined
}

function loginOtpFailure(error: unknown, metadata: LoginOtpMetadata, intent?: LoginOtpIntent): LoginOtpResult {
  const detail = error as { status?: number; code?: string; message?: string } | undefined
  const status = metadata.status ?? detail?.status
  // An explicit sign-in never creates an account, so GoTrue refuses an unregistered address with
  // otp_disabled ("Signups not allowed for otp"). Say that in the person's language instead of the raw server text.
  const notRegistered = intent?.kind === 'login'
    && (detail?.code === 'otp_disabled' || /signups not allowed for otp/i.test(detail?.message ?? ''))
  const limited = status === 429 || detail?.code === 'over_email_send_rate_limit'
  const bodyWait = detail?.message?.match(/(?:after|in)\s+(\d+)\s+seconds?/i)?.[1]
  const cause = metadata.networkError ?? (status !== undefined && status !== detail?.status
    ? { status, code: detail?.code, message: detail?.message ?? String(error) } : error)
  const needsConsent = signupConsentRequired(error, status)
  const refused = signupRefusal(detail, status)
  if (refused) return { success: false, error: refused, reason: 'signup_refused', status, code: detail!.code }
  return {
    success: false,
    error: needsConsent ? i18n.t('auth.signup.consentRequired', { ns: 'main' })
      : notRegistered ? i18n.t('auth.signup.notRegistered', { ns: 'main' })
      : userVisibleAuthError(cause, 'sendOtp'),
    ...(needsConsent ? { reason: 'signup_consent_required' as const } : {}),
    ...(status === undefined ? {} : { status }),
    ...(detail?.code ? { code: detail.code } : {}),
    ...(limited ? { retryAfterSeconds: Math.max(1, metadata.retryAfterSeconds ?? (bodyWait ? Number(bodyWait) : 30)) } : {}),
  }
}

type IdentityUserProfilePatch = {
  display_name?: string
  avatar?: string
  bio?: string | null
}

async function updateIdentityUserProfile(userId: string, patch: IdentityUserProfilePatch): Promise<string | null> {
  const { error } = await identityDb
    .from('users')
    .update(dbPayload(patch))
    .eq('id', userId)
  // A content refusal (@@@safety) is said in words; the account page draws what this returns.
  return error ? (CN_BUILD ? messageForUser(error) : error.message) : null
}

export async function hydrateIdentityAuthUser(user: User, signal: AbortSignal): Promise<AuthUser | null> {
  const [identityUser] = await readDisplayIdentities([user.id], signal)
  if (!identityUser) return null
  return {
    id: user.id,
    accountKind: edition.accountKind(user.app_metadata),
    gugu_number: identityUser.gugu_number,
    email: accountEmail(user.email),
    nickname: identityUser.display_name,
    avatarUrl: identityUser.avatar ?? undefined,
    bio: identityUser.bio,
  }
}

export const authService = {
  requestLoginOtp(email: string, intent?: LoginOtpIntent): Promise<LoginOtpResult> {
    if (intent?.kind === 'signup' && !validSignupConsent(intent.consent)) {
      return Promise.resolve({ success: false, reason: 'signup_consent_required', error: i18n.t('auth.signup.consentRequired', { ns: 'main' }) })
    }
    return runLoginOtpRequest(email, async (metadata) => {
      const nickname = email.split('@')[0] || 'User'
      const data: Record<string, unknown> = { nickname, display_name: nickname }
      if (intent?.kind === 'signup') data.cross_border_consent = {
        document_version: intent.consent.document_version, accepted_at: intent.consent.accepted_at,
      }
      try {
        const { error } = await supabase.auth.signInWithOtp({
          email,
          options: { shouldCreateUser: intent?.kind !== 'login', data }
        })
        return error ? loginOtpFailure(error, metadata, intent) : { success: true }
      } catch (error) {
        authLog.error(
          { error: error instanceof Error ? error.message : String(error) },
          'request login OTP failed',
        )
        return loginOtpFailure(error, metadata, intent)
      }
    }, loginOtpRequestKey(email, intent))
  },

  async verifyLoginOtp(email: string, token: string): Promise<AuthResult> {
    try {
      const { data, error } = await supabase.auth.verifyOtp({ email, token, type: 'email' })
      if (error) return { success: false, error: userVisibleAuthError(error), otpRejected: isOtpRejectedError(error) }
      if (!data.session) return { success: false, error: i18n.t('auth.verifyFailed', { ns: 'main' }) }
      return { success: true, userId: data.user?.id, session: data.session }
    } catch (error) {
      authLog.error(
        { error: error instanceof Error ? error.message : String(error) },
        'verify login OTP failed',
      )
      return { success: false, error: userVisibleAuthError(error) }
    }
  },

  async updateNickname(userId: string, nickname: string): Promise<{ success: boolean; error?: string }> {
    const signIn = async () => {
      const { error } = await supabase.auth.updateUser({ data: { nickname } })
      return error ? userVisibleAuthError(error) : null
    }
    const profile = () => updateIdentityUserProfile(userId, { display_name: nickname })
    // China edition: the profile first. It is the write a content rule can refuse, and a refused name must not stay on the sign-in.
    for (const write of CN_BUILD ? [profile, signIn] : [signIn, profile]) {
      const failed = await write()
      if (failed) return { success: false, error: failed }
    }
    return { success: true }
  },

  async updateBio(userId: string, bio: string): Promise<{ success: boolean; error?: string }> {
    const profileError = await updateIdentityUserProfile(userId, { bio: bio.trim() || null })
    if (profileError) return { success: false, error: profileError }
    return { success: true }
  },

  async updateAvatar(userId: string, file: File): Promise<{ success: boolean; avatarUrl?: string; error?: string }> {
    // 每次上传一个新 key(同 agent 头像,contacts.ts 的 uploadOwnedAgentAvatar):URL 一换,缓存里的旧图就冒充不了新图(#6314)。
    // 首段仍是 userId —— 桶的 RLS 与注销清理按它认归属。上一个对象不删:真人改资料还不发账号修订(#6367),
    // 别的客户端在下一次读身份之前手里还是旧 URL。
    const ext = file.name.split('.').pop() ?? 'jpg'
    const path = `${userId}.${crypto.randomUUID()}.${ext}`
    // 新 key 的字节永不再变:让客户端缓存一年(与 agent 头像同),重登时直接读本地缓存、不再回源等图。
    const { error: uploadError } = await dataClient.storage.from('avatars').upload(path, file, { cacheControl: '31536000' })
    if (uploadError) return { success: false, error: uploadError.message }
    const { data: { publicUrl } } = dataClient.storage.from('avatars').getPublicUrl(path)
    const { error: updateError } = await supabase.auth.updateUser({ data: { avatar_url: publicUrl } })
    if (updateError) return { success: false, error: updateError.message }
    const profileError = await updateIdentityUserProfile(userId, { avatar: publicUrl })
    if (profileError) return { success: false, error: profileError }
    return { success: true, avatarUrl: publicUrl }
  }
}
