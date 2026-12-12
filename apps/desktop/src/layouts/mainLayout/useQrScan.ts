import { useCallback, useEffect, useState } from 'react'
import type { TFunction } from 'i18next'
import type { SidebarTab } from '@gugu/core/shared/enums/sidebarTabModels'
import type { useToast } from '../../components/toastContext'
import { resolveQrScanRoute, type QrScanRoute } from '../../lib/qrScanRoute'
import { describeBarcodeScanError } from '../../lib/session/barcodeScanError'
import { platform } from '../../platform'
import { PlatformError } from '../../platform/errors'

export function useQrScan(activeTab: SidebarTab, setActiveTab: (tab: SidebarTab) => void, toast: ReturnType<typeof useToast>['toast'], t: TFunction<'main'>) {
  // @@@scan-orchestrate (#537) - the scan entry now lives in the chat-list "+" menu, but a decoded QR
  const [scanSeed, setScanSeed] = useState<{ route: QrScanRoute; token: number } | null>(null)
  const [cameraPermissionSheetOpen, setCameraPermissionSheetOpen] = useState(false)

  // 相机扫到的码,和系统交给 App 的同一条短链(官网 /j/ 页拉起 App),走同一条路。
  const openScanRoute = useCallback((route: QrScanRoute) => {
    setActiveTab('contacts')
    setScanSeed({ route, token: Date.now() })
  }, [setActiveTab])

  // The notification route belongs to this visit, not the next manual opening of Contacts.
  useEffect(() => {
    if (activeTab !== 'contacts') setScanSeed(seed => seed?.route.nav === 'new_requests' ? null : seed)
  }, [activeTab])

  const handleScan = async () => {
    let raw: string | null
    try {
      raw = await platform.scanQrCode()
    } catch (err) {
      // product spec:相机没开是「缺了干不了活」—— 当场拦下并给一步去开的路,❌ 只丢一句 toast。
      if (
        err instanceof PlatformError
        && err.code === 'BARCODE_SCAN_CAMERA_PERMISSION_DENIED'
        && platform.systemPermissions.includes('camera')
      ) {
        setCameraPermissionSheetOpen(true)
        return
      }
      // fail-loud (#1122): surface the real reason (permission / plugin / device) instead of a
      // generic failure — and never confuse it with a user cancel (which returns null below).
      const reason = describeBarcodeScanError(err, t)
      toast(t('shell.toast.scanFailed', { reason }), 'error')
      return
    }
    if (!raw) return // user cancelled
    const route = resolveQrScanRoute(raw)
    if (!route) {
      toast(t('shell.toast.qrUnrecognized'), 'error')
      return
    }
    openScanRoute(route)
  }
  return { scanSeed, cameraPermissionSheetOpen, setCameraPermissionSheetOpen, openScanRoute, handleScan }
}
