import { PhoneBottomSheetHeader } from '@/mobile/PhoneBottomSheetHeader'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { platform } from '../platform'
import { AskSheet, AskText } from './ui/Ask'
import { Sheet } from './ui/Sheet'
import { Button } from './ui/Button'
import { useMobileShell } from '../hooks/useMobileShell'

/**
 * 扫码时相机权限没开(product spec「缺了干不了活的」):动作当场拦下,明说,并给一步去开的路。
 *
 * 「去开启」:系统还肯弹框就再弹一次;不肯弹了就直达系统里咕咕的应用详情;连那一页都跳不过去就说清去哪改。
 * 开好了就收起,❌ 不替用户重扫 —— 从系统设置回来时扫码那一帧早已不在,让他自己再点一次扫码最可预期。
 */
export function CameraPermissionSheet({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('main')
  const mobile = useMobileShell()
  const [pending, setPending] = useState(false)
  const [unreachable, setUnreachable] = useState(false)

  const turnOn = async () => {
    setPending(true)
    try {
      const state = await platform.checkSystemPermission('camera')
      if (state === 'granted') {
        onClose()
        return
      }
      if (state === 'prompt') {
        // 又被拒一次就留在这里:此时系统多半已不肯再弹,下一次点「去开启」会直达系统设置。
        if (await platform.requestSystemPermission('camera') === 'granted') onClose()
        return
      }
      if (!(await platform.openSystemPermissionSettings('camera'))) {
        setUnreachable(true)
        return
      }
      if (await platform.checkSystemPermission('camera') === 'granted') onClose()
    } catch {
      // 弹框或跳转本身失败:下一步只剩用户自己去系统设置,照实指路。
      setUnreachable(true)
    } finally {
      setPending(false)
    }
  }

  const text = t(unreachable ? 'shell.cameraPermission.unreachable' : 'shell.cameraPermission.description')
  const actions = <>
    <Button variant="secondary" onClick={onClose}>{t('shell.cameraPermission.cancel')}</Button>
    <Button variant="primary" disabled={pending} onClick={() => { void turnOn() }}>
      {t('shell.cameraPermission.open')}
    </Button>
  </>
  const sheet = { onClose, testId: 'camera-permission-sheet', ariaLabel: t('shell.cameraPermission.title') }
  if (!mobile) return <AskSheet {...sheet} title={sheet.ariaLabel} actions={actions}><AskText role={unreachable ? 'status' : undefined}>{text}</AskText></AskSheet>
  return (
    <Sheet {...sheet} mobileFitContent focusFrame>
      <PhoneBottomSheetHeader title={sheet.ariaLabel} onClose={onClose} />
      <div className="gg-camera-permission-body">
        <div role={unreachable ? 'status' : undefined} className="gg-camera-permission-description text-[var(--muted-fg)]">{text}</div>
        <div className="gg-camera-permission-actions">{actions}</div>
      </div>
    </Sheet>
  )
}
