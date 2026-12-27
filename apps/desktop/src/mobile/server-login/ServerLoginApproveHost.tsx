import { messageForUser } from '@/lib/userFacingError'
import { useCallback, useEffect, useState } from 'react'
import { parseReferralLink } from '@gugu/core/shared/referralLink'
import { useTranslation } from 'react-i18next'
import { useToast } from '../../components/toastContext'
import { handlesServerLogin, SERVER_LOGIN_APPROVE_EVENT, type ServerLoginApproveDetail } from '../../lib/inAppLinks'
import { openLink } from '../../lib/guguLinks'
import { resolveQrScanRoute, type QrScanRoute } from '../../lib/qrScanRoute'
import { rendererLogger } from '../../lib/log'
import { useMobileShell } from '../../hooks/useMobileShell'
import { platform } from '../../platform'
import { useChatStore } from '../../store/chatContext'
import { ServerLoginApproveSheet } from './ServerLoginApproveSheet'

const log = rendererLogger('mobile/server-login')

/**
 * 「批准机器」页的宿主,挂在登录后的整棵树上(与 ShareIntakeHost 同一处)。手机和桌面都在当前账号内核对本后端的请求。
 * 两个入口都经统一 openLink:聊天里点的链接、系统交给 App 的链接(subscribeOpenedLinks;
 * 没登录时到的那一条由平台留着,登录后订阅时补发)。后来的那一条为准:人最后点的才是他此刻要批的。
 * 系统交给 App 的邀请短链(官网 /j/ 页拉起的 gugu://…/j/?<code>)也在这一个订阅里认出,交给与相机扫码同一条路。
 */
export function ServerLoginApproveHost({ active, onScanRoute }: { active: boolean; onScanRoute: (route: QrScanRoute) => void }) {
  const { t } = useTranslation('settings')
  const { toast } = useToast()
  const mobile = useMobileShell()
  const { chatsRead } = useChatStore('chatsRead')
  const [code, setCode] = useState<string | null>(null)
  const on = active && handlesServerLogin(mobile)
  useEffect(() => {
    if (!on) return
    const take = (event: Event) => {
      event.preventDefault()
      setCode((event as CustomEvent<ServerLoginApproveDetail>).detail.code)
    }
    window.addEventListener(SERVER_LOGIN_APPROVE_EVENT, take)
    // 系统按 manifest 把链接交给了咕咕,咕咕却认不出(打包时 manifest 的库与网页连的库不一致):说出来,❌ 当没点过。
    // 不转交浏览器:系统会按同一条 intent-filter 再交回咕咕。
    // Native retains the launch URL until subscription; navigation needs this account's chat list first.
    const unsubscribe = mobile && chatsRead ? platform.subscribeOpenedLinks?.((url) => {
      // An invite link is kept by watchReferralLinks and confirmed in the referral field; nothing opens here.
      if (parseReferralLink(url)) return
      const route = resolveQrScanRoute(url)
      if (route) { onScanRoute(route); return }
      const opening = openLink(url)
      if (opening) { void opening.catch((error: unknown) => toast(messageForUser(error, { fallback: t('devices.approveServer.loadFailed'), scope: 'phone/server-approval' }), 'error')); return }
      log.warn({ url: url.split('?')[0] }, 'opened link not recognised')
      toast(t('devices.approveServer.unrecognised'), 'error')
    }, (error) => toast(messageForUser(error, { fallback: t('devices.approveServer.loadFailed'), scope: 'phone/server-approval' }), 'error')) : undefined
    return () => {
      window.removeEventListener(SERVER_LOGIN_APPROVE_EVENT, take)
      unsubscribe?.()
    }
  }, [on, mobile, chatsRead, t, toast, onScanRoute])
  const done = useCallback(() => setCode(null), [])
  return <ServerLoginApproveSheet code={code} onDone={done} />
}
