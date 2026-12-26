/**
 * 看管机器、手机当设备和聊天消息共用咕咕的一条安卓常驻通知。宿主只认一份事实或 null,
 * 各处各自开关会互相关掉对方 —— 看管的机器全离线时一句 null,手机当设备就聋了。
 *
 * 所以各自登记一份「我要它,我在做这件事」,最后一个放手才关。通知上写什么由原生一处决定
 * (GuguOngoingNotification),这里只交事实。
 */
import { platform } from '../platform'
import type { BackgroundWatch } from '../platform/types'
import { rendererLogger } from '../lib/log'

const log = rendererLogger('mobile/background-watch')

type BackgroundWatchOwner = 'agentWatch' | 'phoneDevice' | 'chatNotifications'

const claims = new Map<BackgroundWatchOwner, Partial<BackgroundWatch>>()

export function backgroundWatchFacts(current: ReadonlyMap<BackgroundWatchOwner, Partial<BackgroundWatch>>): BackgroundWatch | null {
  if (current.size === 0) return null
  return Object.assign({ computers: 0, messages: false, phone: false, action: null }, ...current.values())
}

function apply(): void {
  if (!platform.capabilities.backgroundWatch) return
  void platform.setBackgroundWatch(backgroundWatchFacts(claims)).catch((error: unknown) => {
    // 起不来(例如系统不让从后台启前台服务)就照实记一条 —— ❌ 吞掉:吞掉之后「切后台就收不到 / 调不到」在任何地方都不显形。
    log.error({ error: String(error), owners: [...claims.keys()] }, '后台守着没起来,切后台之后收不到提醒、助理也调不到这台手机')
  })
}

/** 登记(或改内容);返回放手。同一个 owner 再登记一次 = 改通知上的字,不会闪。 */
export function claimBackgroundWatch(owner: BackgroundWatchOwner, facts: Partial<BackgroundWatch>): () => void {
  claims.set(owner, facts)
  apply()
  return () => {
    if (claims.get(owner) !== facts) return
    claims.delete(owner)
    apply()
  }
}
