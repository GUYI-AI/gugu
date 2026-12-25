import { updateOwnSettingsKey } from './ownSettings'
import { withOccupation, type Occupation } from '@gugu/core/shared/firstRun'
import { serverNow } from '@gugu/core/shared/serverClock'
import { identityDb } from './supabase'
import { readOwnOnboardedAt } from './identityReadAdapter'

// 新账号的第一次打开(product spec,#7348)的读写。

const USER_SCOPE = 'user'

// 走完是单向的(onboarded_at 只会从空变成有):这台设备读到过一次「走完」(或在这里走完)就按账号记下,以后门口直接放行,
// ❌ 每次再联网核(断网 / 网慢时老用户被挡在门口)。没记过的照旧读,读不到照旧如实说。存不下(隐私模式)= 下次照旧读。
const doneKey = (userId: string) => `gugu.firstRun.done:${userId}`
export function firstRunDoneHere(userId: string): boolean { try { return localStorage.getItem(doneKey(userId)) !== null } catch { return false } }
export function rememberFirstRunDone(userId: string): void { try { localStorage.setItem(doneKey(userId), '1') } catch { /* 见上 */ } }

// 账号第一次登录时应用会重启进它自己的数据目录(@@@session-data-dir),重启前那个进程可能已经记完「走完」,而它写的
// localStorage 落不了盘。所以「是不是新账号」按服务端记下的时间认,❌ 只认「这一次才记的」。
const NEW_ACCOUNT_WINDOW_MS = 10 * 60_000

/**
 * 账号上还没记过「走完」就记上(换设备不再当新账号)。返回 firstTime = 这一次才记的,newAccount = 刚记上不久。读不到、记不上就 throw ——
 * 门口如实说,❌ 当走完放行。由服务端按本人记(identity.finish_first_run,gugu-supabase #7348);
 * 返回 null = 没记上(不是本人 / 读不到这一行)。
 */
export async function enterFirstRun(userId: string): Promise<{ firstTime: boolean; newAccount: boolean }> {
  const onboardedAt = await readOwnOnboardedAt(userId)
  if (onboardedAt) return { firstTime: false, newAccount: serverNow() - Date.parse(onboardedAt) < NEW_ACCOUNT_WINDOW_MS }
  const { data, error } = await identityDb.rpc('finish_first_run')
  if (error) throw new Error(error.message)
  if (typeof data !== 'string' || !data) throw new Error('finish_first_run returned no timestamp')
  return { firstTime: true, newAccount: true }
}

/** 读-改-写同一行:配置里别的键(建 agent 的默认值)原样留着。 */
export async function writeOccupation(userId: string, occupation: Occupation): Promise<void> {
  await updateOwnSettingsKey(userId, USER_SCOPE, 'profile', (value) => withOccupation({ profile: value }, occupation).profile)
}
