import { platform } from '@/platform'
import { edgeFunctionError } from '../account/edgeFunctionError'
import { rendererLogger } from '../log'
import { billingLinksAvailable, dashboardSharesLogin, dashboardUrl, type DashboardSection } from './appLinks'

const log = rendererLogger('billing/open-dashboard')
const HANDOFF_WAIT_MS = 4_000

/**
 * 把这里的登录带进面板(gugu-dev#1872):以自己的会话向 dashboard-handoff 领一个只签给本人、一次性的
 * magiclink token_hash。领不到(没登录、断网、函数出错)或这次构建连的不是面板那套库(appLinks.ts dashboardSharesLogin),就照旧打开面板,在那里用邮箱验证码登录 —— 原因写进日志。
 */
async function dashboardHandoffToken(): Promise<string | null> {
  if (!dashboardSharesLogin()) return null
  try {
    // Loaded on click: supabase.ts builds its client (and touches window.localStorage) at import, and this module is
    // imported by menus that also run where no window exists.
    const { dataClient } = await import('../supabase')
    // The click waits for this answer before any browser opens, and further clicks are ignored meanwhile: a stuck
    // backend must not hold the button for long (measured without a cap: about 20 s before the plain dashboard opened).
    const { data, error } = await dataClient.functions.invoke('dashboard-handoff', { body: {}, timeout: HANDOFF_WAIT_MS })
    if (error) throw new Error(await edgeFunctionError(error))
    const token = (data as { token_hash?: unknown } | null)?.token_hash
    if (typeof token !== 'string' || !token) throw new Error('dashboard-handoff answered without token_hash')
    return token
  } catch (error) {
    log.warn({ reason: error instanceof Error ? error.message : String(error) }, 'dashboard-handoff: opening the dashboard without the app login')
    return null
  }
}

/**
 * 去网页面板(开会员、续费、加量包)—— 所有入口都走这里。三端同一条路:Electron 里 window.open 被主窗口的
 * setWindowOpenHandler 交给系统浏览器,网页版是用户自己浏览器里的新标签,手机交给系统浏览器。
 * 网页版要先在点击当下同步占住新标签(领凭证要等网络,之后再 window.open 会被弹窗拦截),领到后再给它设地址。
 * ❌ 任务页那条 `rpc.app.openExternal`:网页版上它由服务器那台机器执行,开不到用户眼前(#7056)。
 */
// 领凭证还没回来时再点:不再领、不再开。再领一个会把上一个顶掉(GoTrue 每人只留最新的一次性凭据),
// 先开的那个标签页就会落到「登录已失效」。
let opening = false

export function openDashboard(section?: DashboardSection): void {
  if (!billingLinksAvailable() || opening) return
  opening = true
  const reserved = platform.kind === 'web' ? window.open('about:blank', '_blank') : null
  void dashboardHandoffToken().then((token) => {
    const url = dashboardUrl(section, token)
    if (reserved) {
      reserved.opener = null
      reserved.location.replace(url)
    } else {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }).finally(() => { opening = false })
}
