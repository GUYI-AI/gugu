import { observedCapability } from '../installationCapabilities'
import { accountCanPurchase } from '../billing/purchaseFact'
import { Capacitor } from '@capacitor/core'
import { OFFICIAL_SITE_ORIGIN, siteOrigin, sitePage } from '@gugu/core/shared/siteOrigin'

// @@@app-links - shared deploy-time download links. QR codes and share links point at the build's site instead (qrPayload.ts @@@short-qr).

/**
 * 顾客自助面板:买会员、买加量包、兑礼品码、看购买记录与申请退款,全在这里。
 *
 * app 内**不重复这些界面** —— 档位与价格是营销内容,烧进桌面包就意味着调一次价要发一次版,
 * 而已装的旧版本会一直对着用户报过期价格。网页改完刷新即生效,那里是唯一真值。
 */
const billingDashboard = sitePage('dashboard/')
/** Empty only on a build without a site, where billingLinksAvailable() is false and no link renders. */
export const GUGU_BILLING_URL = billingDashboard ?? ''

/** 积分充值直达加量包页;会员管理和账单等入口仍使用面板总览。 */
export const GUGU_TOPUP_URL = `${GUGU_BILLING_URL}#topup`

/**
 * The first iOS package displays account entitlements without purchase links; an account that cannot buy has none either,
 * and neither has a build whose account the panel does not know.
 */
export function billingLinksAvailable(): boolean {
  return billingDashboard !== null && observedCapability('billing') && !(Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios')
    && accountCanPurchase() && !panelHasOtherAccounts()
}

/** vite define(vite.config.mts serverChannelForDb):这次构建连的是正式库就是 `stable`。单测里没有。 */
declare const __GUGU_SERVER_CHANNEL__: 'stable' | 'beta' | undefined

/** 面板是官网、这次构建连的不是正式库(Beta、开发版):那是另一套账号,在那儿付的钱这边看不到。 */
function panelHasOtherAccounts(): boolean {
  return siteOrigin() === OFFICIAL_SITE_ORIGIN && typeof __GUGU_SERVER_CHANNEL__ === 'string' && __GUGU_SERVER_CHANNEL__ !== 'stable'
}

/**
 * 面板登录的是它自己那套账号。只有连着正式库的构建,这里登着的人在面板上才是同一个账号;
 * 其它构建带过去的登录面板认不了(每次都落到「登录已失效」),还把那套库的凭据送去了别处。
 */
export function dashboardSharesLogin(): boolean {
  return typeof __GUGU_SERVER_CHANNEL__ === 'string' && __GUGU_SERVER_CHANNEL__ === 'stable'
}

/** `computer`:去买(或续)这一种云电脑,面板按地址里的 `?computer=` 出那张结账页。 */
export type DashboardSection = 'topup' | { computer: string }

/**
 * 面板地址。带 token_hash 时放进 fragment(#handoff=…):fragment 不进服务器日志、不进 Referer;
 * 面板落地第一件事就把它从地址栏和历史里抹掉、换成自己的会话(gugu-website dashboard/src/lib/handoff.ts)。
 * 怎么打开见 `openDashboard`(./openDashboard.ts)。
 */
export function dashboardUrl(section?: DashboardSection, tokenHash?: string | null): string {
  const query = typeof section === 'object' ? `?computer=${encodeURIComponent(section.computer)}` : ''
  const parts = [typeof section === 'string' ? section : null, tokenHash ? `handoff=${encodeURIComponent(tokenHash)}` : null].filter(Boolean)
  return `${GUGU_BILLING_URL}${query}${parts.length ? `#${parts.join('&')}` : ''}`
}
