import { observedCapability } from '../installationCapabilities'
import { accountCanPurchase } from '../billing/purchaseFact'
import { Capacitor } from '@capacitor/core'
import { OFFICIAL_SITE_ORIGIN, siteOrigin, sitePage } from '@gugu/core/shared/siteOrigin'
import { backend } from '@gugu/core/cloud/backend'

// @@@app-links - shared deploy-time download links. QR codes and share links point at the build's site instead (qrPayload.ts @@@short-qr).

/**
 * 网页面板:账单、退款和礼品码。个人账号买东西在 app 里付(lib/billing/openPurchase);面板那边照样能买,给不显示购买入口的 iOS 用户。
 */
const billingDashboard = sitePage('dashboard/')
/** Empty only on a build without a site, where billingPanelAvailable() is false and no link renders. */
export const GUGU_BILLING_URL = billingDashboard ?? ''

/**
 * Whether this account buys here. The first iOS package displays account entitlements without purchase entries; an
 * account that cannot buy has none either.
 */
export function canPurchaseHere(): boolean {
  return observedCapability('billing') && !(Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios') && accountCanPurchase()
}

/** The web panel knows this build's account, for an account that buys here. */
export function billingPanelAvailable(): boolean {
  return billingDashboard !== null && canPurchaseHere() && !panelHasOtherAccounts()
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
  return backend().siteSharesLogin === true
}

/**
 * 面板的账单页地址。带 token_hash 时放进 fragment(#handoff=…):fragment 不进服务器日志、不进 Referer;
 * 面板落地第一件事就把它从地址栏和历史里抹掉、换成自己的会话(gugu-website dashboard/src/lib/handoff.ts)。
 * 怎么打开见 `openDashboard`(./openDashboard.ts)。
 */
export function dashboardUrl(tokenHash?: string | null): string {
  return `${GUGU_BILLING_URL}#billing${tokenHash ? `&handoff=${encodeURIComponent(tokenHash)}` : ''}`
}
