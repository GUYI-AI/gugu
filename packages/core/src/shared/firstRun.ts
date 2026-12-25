/** 账号上的「身份」(设置 → 账户里改):纯规则。读写库在 app 侧。 */

export const OCCUPATION_KEYS = ['student', 'research', 'engineering', 'product', 'design', 'marketing'] as const
type OccupationKey = (typeof OCCUPATION_KEYS)[number]

/** 选「其他」时写的那一句的上限。 */
export const OCCUPATION_OTHER_MAX = 40

/** 账号上的「身份」:预设之一,或「其他」+ 人写的一句。 */
export type Occupation = { key: OccupationKey } | { key: 'other'; text: string }

const PROFILE_KEY = 'profile'

function isOccupationKey(value: unknown): value is OccupationKey {
  return typeof value === 'string' && (OCCUPATION_KEYS as readonly string[]).includes(value)
}

/** 从 scope 'user' 的配置里读身份。没设过 = null;设得不对(手改过库)= throw,❌ 当成没设过让人重填。 */
export function parseOccupation(config: Record<string, unknown>): Occupation | null {
  const profile = config[PROFILE_KEY]
  if (profile === undefined) return null
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) throw new Error('user_settings.profile is malformed')
  const { occupation, occupationText } = profile as { occupation?: unknown; occupationText?: unknown }
  if (occupation === undefined) return null
  if (isOccupationKey(occupation)) return { key: occupation }
  if (occupation === 'other' && typeof occupationText === 'string' && occupationText.trim()) {
    return { key: 'other', text: occupationText.trim() }
  }
  throw new Error('user_settings.profile.occupation is malformed')
}

/** 写回身份:只动 profile 里身份那两格,配置里别的键原样留着(同一行还装着建 agent 的默认值)。 */
export function withOccupation(config: Record<string, unknown>, occupation: Occupation): Record<string, unknown> {
  const current = config[PROFILE_KEY]
  const profile = current && typeof current === 'object' && !Array.isArray(current) ? { ...(current as Record<string, unknown>) } : {}
  profile.occupation = occupation.key
  if (occupation.key === 'other') profile.occupationText = occupation.text.trim().slice(0, OCCUPATION_OTHER_MAX)
  else delete profile.occupationText
  return { ...config, [PROFILE_KEY]: profile }
}

/** 选「其他」却没写那一句 = 还不算填好。 */
export function occupationComplete(occupation: Occupation | null): occupation is Occupation {
  if (!occupation) return false
  return occupation.key !== 'other' || occupation.text.trim().length > 0
}
