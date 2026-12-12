import { useCallback, useEffect, useRef } from 'react'
import { createSelectStore, useSelect } from '../../lib/selectStore'
import { platform } from '../../platform'
import type { IncomingShare } from '../../platform/types'
import { ShareIntakeSheet } from './ShareIntakeSheet'

/**
 * 别的 App 分享给咕咕的入口(product spec),挂在登录后的整棵树上。
 * 没登录时分享进来的那一份由宿主留着,这里一订阅就补发过来 —— 登录完直接到「发送到」页。
 * 上一份还没选会话时又来一份,以新的为准:用户最后一次点的分享才是他此刻要发的。
 */
/** The share last sent here and not finished: this device's, owned by the host below; the newest wins. */
const pending = createSelectStore<IncomingShare | (() => void) | null>(null)

export function ShareIntakeHost({ active }: { active: boolean }) {
  const share = useSelect(pending, (value) => value, Object.is)
  useEffect(() => {
    if (!active || !platform.subscribeIncomingShares) return
    return platform.subscribeIncomingShares((incoming) => pending.set(incoming))
  }, [active])
  // Closing keeps the sheet (and the share it shows) until it has gone; then the chat opens, if one was picked.
  const done = useCallback((afterClose?: () => void) => pending.set(afterClose ?? (() => {})), [])
  const incoming = share && typeof share !== 'function' ? share : null
  const shown = useRef<IncomingShare | null>(null)
  if (incoming) shown.current = incoming
  return share && shown.current ? <ShareIntakeSheet share={shown.current} open={incoming !== null} onDone={done}
    onClosed={() => { if (typeof share === 'function') { share(); pending.set(null) } }} /> : null
}
