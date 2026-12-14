import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { AppConsentSheet } from '@/components/appBundle/AppConsentSheet'
import { APP_CONSENT_ANSWER_EVENT, APP_CONSENT_EVENT, type AppConsentEventDetail } from '@/session/shared/extensions/host-actions'
import { i18n } from '@/i18n'
import '@/i18n/registerMessagingCatalog'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import '@/styles/tokens.css'
import '@renderer/lib/stores/app-state'
import { translateSessionMessage } from '@renderer/localization/locale-store'

vi.mock('@/platform', async original => {
  const actual = await original<typeof import('@/platform')>()
  return { ...actual, platform: { ...actual.platform, kind: 'web' } }
})

it.each([{ width: 348, height: 694 }, { width: 1100, height: 800 }])('renders the same synthetic F68 ask at $width px', async ({ width, height }) => {
  await page.viewport(width, height)
  await i18n.changeLanguage('zh-CN')
  const previousTheme = document.documentElement.dataset.theme
  document.documentElement.dataset.theme = 'light'
  const harness = createReactHarness()
  const response = vi.fn()
  window.addEventListener(APP_CONSENT_ANSWER_EVENT, response)
  try {
    await renderWithAppProviders(harness, <AppConsentSheet />)
    const toolsNote = translateSessionMessage('apps.consentToolsListed')
    const ask: AppConsentEventDetail = {
      type: 'ask', requestId: 'phone-2694-f68-fixture', shown: false,
      title: '交互设计验收请求安装 DataFlow',
      description: `来自咕咕市场\n\n读取你所在的所有对话中的文件，以及 Mac Studio 上各个智能体的文件\n读取已保存的对话\n${toolsNote}`,
      details: { label: '详情', caption: '合成的权限说明', lines: ['fixture:read'] },
      requester: { name: '交互设计验收', agentUserId: null },
      confirmLabel: '安装', cancelLabel: '不安装',
    }
    await act(async () => window.dispatchEvent(new CustomEvent(APP_CONSENT_EVENT, { detail: ask })))
    expect(ask.shown).toBe(true)
    const sheet = page.getByTestId('app-consent-sheet')
    await expect.element(sheet).toBeVisible()
    const note = sheet.getByText(toolsNote, { exact: true }).element()
    expect(note.tagName).toBe(width === 348 ? 'P' : 'LI')
    const confirm = page.getByTestId('app-consent-confirm').element()
    const cancel = page.getByTestId('app-consent-cancel').element()
    if (width === 348) {
      await vi.waitFor(() => expect(document.activeElement).toBe(sheet.element()))
      expect(confirm.getBoundingClientRect().top).toBeGreaterThan(cancel.getBoundingClientRect().bottom)
      const bounds = sheet.element().getBoundingClientRect()
      const header = sheet.element().querySelector('.gg-phone-bottom-sheet-header')!
      expect(header.querySelector('h2')?.id).toBe(sheet.element().getAttribute('aria-labelledby'))
      const grip = header.querySelector('.gg-phone-sheet-drag-handle > span')!.getBoundingClientRect()
      expect([grip.width, grip.height]).toEqual([36, 4])
      expect(grip.top - bounds.top - (sheet.element() as HTMLElement).clientTop).toBeCloseTo(12, 0)
      expect(header.querySelector('.gg-phone-bottom-sheet-close')?.getBoundingClientRect().width).toBe(44)
      expect(bounds.left).toBeCloseTo(8, 0)
      expect(width - bounds.right).toBeCloseTo(8, 0)
      expect(getComputedStyle(confirm).backgroundColor).toBe('rgb(10, 10, 10)')
      const permission = sheet.getByText('读取你所在的所有对话中的文件，以及 Mac Studio 上各个智能体的文件', { exact: true }).element()
      expect(Number(getComputedStyle(permission).fontWeight)).toBeGreaterThanOrEqual(600)
      const permissionList = getComputedStyle(permission.parentElement!)
      expect(permissionList.listStyleType).toBe('none')
      expect(permissionList.paddingInlineStart).toBe('0px')
      expect(Number.parseFloat(getComputedStyle(note).fontSize)).toBeLessThan(Number.parseFloat(getComputedStyle(permission).fontSize))
      await expect.element(sheet.getByText('来自咕咕市场', { exact: true })).toBeVisible()
    } else {
      expect(sheet.element().querySelector('.gg-phone-bottom-sheet-header')).toBeNull()
      expect(confirm.getBoundingClientRect().left).toBeGreaterThan(cancel.getBoundingClientRect().right)
      expect(confirm.getBoundingClientRect().top).toBeCloseTo(cancel.getBoundingClientRect().top)
    }
    const capture = import.meta.env.VITE_PHONE_2694_D_CAPTURE
    if (capture) {
      await document.fonts.ready
      expect([window.innerWidth, window.innerHeight]).toEqual([width, width === 348 ? 694 : 800])
      await page.screenshot({ path: `__screenshots__/phone-2694-D/F68-${width}-${capture}.png`, animations: 'disabled' })
    }
    await page.getByTestId('app-consent-cancel').click()
    expect(response).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ detail: {
      requestId: ask.requestId, outcome: 'declined',
    } }))
  } finally {
    window.removeEventListener(APP_CONSENT_ANSWER_EVENT, response)
    harness.cleanup()
    if (previousTheme === undefined) delete document.documentElement.dataset.theme
    else document.documentElement.dataset.theme = previousTheme
  }
})
