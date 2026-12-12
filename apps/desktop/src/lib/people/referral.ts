// @@@referral-entry 邀请链接是个人邀请码 https://gugu.nextmind.space/j/?r=<code>(@gugu/core/shared/referralLink)。
// 系统把它交给 App 时(官网 /j/ 页「打开咕咕」)暂存成待确认的邀请码;登录后由用户在 ReferralClaimField 显式确认,
// 库里 billing.referral_claim 记归因,发奖规则全在库里。只有一个入口:平台的「系统交来的链接」流
// (platform.watchOpenedLinks,桌面和安卓各自实现;网页版没有系统交来的链接,只能手填邀请码)。
import { parseReferralLink } from '@gugu/core/shared/referralLink'
import { rememberPersonalReferral } from '../referralPending'
import type { AppPlatform } from '../../platform/types'
import { rendererLogger } from '../log'

const log = rendererLogger('referral')

/** App 启动时订一次。返回退订。 */
export function watchReferralLinks(watchOpenedLinks: AppPlatform['watchOpenedLinks']): () => void {
  if (!watchOpenedLinks) return () => {}
  return watchOpenedLinks((url) => {
    const personalCode = parseReferralLink(url)
    if (!personalCode) return
    try { rememberPersonalReferral(personalCode) }
    catch { log.error({}, 'personal referral hint could not be saved') }
  }, (error) => log.error({ err: error instanceof Error ? error.message : String(error) }, 'opened links unavailable: invite links are not recorded'))
}
