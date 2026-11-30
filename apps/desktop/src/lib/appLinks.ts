import { Capacitor } from '@capacitor/core'

// @@@app-links - shared deploy-time download links. QR codes and share links point at the official site instead (qrPayload.ts @@@short-qr).
export const GUGU_ANDROID_DOWNLOAD_URL =
  'https://download.gugu.nextmind.space/releases/android/latest/gugu-android.apk'

/**
 * #7199「连接更多设备」的下载地址:正式通道 latest(与官网下载菜单同一组,10-15 逐个实测 200)。
 * 只列真出包的平台;没有包的平台不显示连接入口,❌ 编一个地址。
 */
export const GUGU_DOWNLOAD_URLS = {
  macArm64: 'https://download.gugu.nextmind.space/releases/mac/latest/gugu-mac-arm64.dmg',
  macX64: 'https://download.gugu.nextmind.space/releases/mac/latest/gugu-mac-x64.dmg',
  windowsX64: 'https://download.gugu.nextmind.space/releases/windows/latest/gugu-windows-x64.exe',
  linuxX64: 'https://download.gugu.nextmind.space/releases/linux/latest/gugu-linux-x86_64.AppImage',
  android: GUGU_ANDROID_DOWNLOAD_URL,
} as const

/**
 * 顾客自助面板:买会员、买加量包、兑礼品码、看购买记录与申请退款,全在这里。
 *
 * app 内**不重复这些界面** —— 档位与价格是营销内容,烧进桌面包就意味着调一次价要发一次版,
 * 而已装的旧版本会一直对着用户报过期价格。网页改完刷新即生效,那里是唯一真值。
 */
export const GUGU_BILLING_URL = 'https://gugu.nextmind.space/dashboard/'

/** 积分充值直达加量包页;会员管理和账单等入口仍使用面板总览。 */
export const GUGU_TOPUP_URL = `${GUGU_BILLING_URL}#topup`

/** The first iOS package displays account entitlements without purchase links. */
export function billingLinksAvailable(): boolean {
  return !(Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios')
}

export type DashboardSection = 'topup'

/**
 * 面板地址。带 token_hash 时放进 fragment(#handoff=…):fragment 不进服务器日志、不进 Referer;
 * 面板落地第一件事就把它从地址栏和历史里抹掉、换成自己的会话(gugu-website dashboard/src/lib/handoff.ts)。
 */
export function dashboardUrl(section?: DashboardSection, tokenHash?: string | null): string {
  const parts = [section, tokenHash ? `handoff=${encodeURIComponent(tokenHash)}` : null].filter(Boolean)
  return parts.length ? `${GUGU_BILLING_URL}#${parts.join('&')}` : GUGU_BILLING_URL
}
