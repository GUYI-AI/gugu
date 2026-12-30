// @vitest-environment jsdom
// The shell's QR scan (chat-list "+" → scan): what a scan result does to the shell, pinned as it behaves today.
import { act, useState } from 'react'
import type { SidebarTab } from '@gugu/core/shared/enums/sidebarTabModels'
import type { TFunction } from 'i18next'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createContactQrPayload, createGuguQrUrl } from '@gugu/core/shared/qrPayload'
import { createNode, createReactHarness } from '../../../support/testHarness'
import { PlatformError } from '../../../../apps/desktop/src/platform/errors'

const platformMock = vi.hoisted(() => ({ scanQrCode: async (): Promise<string | null> => null, systemPermissions: ['camera'] as string[] }))
vi.mock('../../../../apps/desktop/src/platform', () => ({ platform: platformMock }))

const { useQrScan } = await import('../../../../apps/desktop/src/layouts/mainLayout/useQrScan')

const t = ((key: string, options?: Record<string, unknown>) => options ? `${key} ${JSON.stringify(options)}` : key) as unknown as TFunction<'main'>
let harness = createReactHarness()
let scan: ReturnType<typeof useQrScan>
const setActiveTab = vi.fn()
const toast = vi.fn()
let changeTab: (tab: SidebarTab) => void
function Probe() {
  const [tab, setTab] = useState<SidebarTab>('chats')
  changeTab = setTab
  scan = useQrScan(tab, nextTab => { setTab(nextTab); setActiveTab(nextTab) }, toast, t)
  return null
}

beforeEach(async () => {
  harness = createReactHarness()
  setActiveTab.mockReset()
  toast.mockReset()
  platformMock.systemPermissions = ['camera']
  await harness.render(createNode(Probe))
})
afterEach(() => harness.cleanup())

describe('useQrScan', () => {
  it('starts with no scan seed and the camera sheet closed', () => {
    expect(scan.scanSeed).toBeNull()
    expect(scan.cameraPermissionSheetOpen).toBe(false)
  })

  it('a cancelled scan does nothing', async () => {
    platformMock.scanQrCode = async () => null
    await act(async () => { await scan.handleScan() })
    expect(setActiveTab).not.toHaveBeenCalled()
    expect(toast).not.toHaveBeenCalled()
    expect(scan.scanSeed).toBeNull()
  })

  it('a contact code opens Contacts seeded with the add-friend search', async () => {
    platformMock.scanQrCode = async () => createGuguQrUrl(createContactQrPayload(123456))
    await act(async () => { await scan.handleScan() })
    expect(setActiveTab).toHaveBeenCalledExactlyOnceWith('contacts')
    expect(scan.scanSeed?.route).toEqual({ nav: 'add_friend', query: '123456' })
    expect(typeof scan.scanSeed?.token).toBe('number')
    expect(toast).not.toHaveBeenCalled()
  })

  it('an unrecognized code is said, and nothing opens', async () => {
    platformMock.scanQrCode = async () => 'not a gugu code'
    await act(async () => { await scan.handleScan() })
    expect(toast).toHaveBeenCalledExactlyOnceWith('shell.toast.qrUnrecognized', 'error')
    expect(setActiveTab).not.toHaveBeenCalled()
    expect(scan.scanSeed).toBeNull()
  })

  it('a denied camera opens the permission sheet where the platform can grant it, without a toast', async () => {
    platformMock.scanQrCode = async () => { throw new PlatformError('BARCODE_SCAN_CAMERA_PERMISSION_DENIED') }
    await act(async () => { await scan.handleScan() })
    expect(scan.cameraPermissionSheetOpen).toBe(true)
    expect(toast).not.toHaveBeenCalled()
    await act(async () => { scan.setCameraPermissionSheetOpen(false) })
    expect(scan.cameraPermissionSheetOpen).toBe(false)
  })

  it('a denied camera where the platform cannot grant it is said as a scan failure', async () => {
    platformMock.systemPermissions = []
    platformMock.scanQrCode = async () => { throw new PlatformError('BARCODE_SCAN_CAMERA_PERMISSION_DENIED') }
    await act(async () => { await scan.handleScan() })
    expect(scan.cameraPermissionSheetOpen).toBe(false)
    expect(toast).toHaveBeenCalledExactlyOnceWith('shell.toast.scanFailed {"reason":"shell.toast.scanCameraPermissionDenied"}', 'error')
  })

  it('any other scan error is said with its reason, and nothing opens', async () => {
    platformMock.scanQrCode = async () => { throw new Error('plugin missing') }
    await act(async () => { await scan.handleScan() })
    expect(toast).toHaveBeenCalledTimes(1)
    expect(toast.mock.calls[0]?.[0]).toMatch(/^shell\.toast\.scanFailed /)
    expect(toast.mock.calls[0]?.[1]).toBe('error')
    expect(setActiveTab).not.toHaveBeenCalled()
  })

  it('a route handed in directly (a system short link) opens Contacts seeded with it', async () => {
    await act(async () => { scan.openScanRoute({ nav: 'group_join', publicId: 42, joinToken: 'token' }) })
    expect(setActiveTab).toHaveBeenCalledExactlyOnceWith('contacts')
    expect(scan.scanSeed?.route).toEqual({ nav: 'group_join', publicId: 42, joinToken: 'token' })
  })

  it.each([
    { nav: 'new_requests' as const },
    { nav: 'group_join' as const, publicId: 42, joinToken: 'token' },
    { nav: 'add_friend' as const, query: '123456' },
  ])('leaves the $nav route behind when Contacts is closed and opened normally again', async (route) => {
    await act(async () => { scan.openScanRoute(route) })
    expect(scan.scanSeed?.route).toEqual(route)
    await act(async () => { changeTab('chats') })
    await act(async () => { changeTab('contacts') })
    expect(scan.scanSeed).toBeNull()
  })
})
