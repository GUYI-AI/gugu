import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { NoticeDeckSlot, NoticeHost } from '@/components/NoticeHost'
import { notify, dismissNotice } from '@/lib/notices'
import { readThemePreference, writeThemePreference } from '@renderer/lib/theme/host-theme'
import { clickElement, createReactHarness } from '../../../../../../../tests/support/testHarness'
import { until, waitForEntranceSettled } from '../../../../../../../tests/support/awaitCondition'
import { i18n } from '@/i18n/runtime'
import '@/i18n/registerMainCatalog'
import '@/styles/tokens.css'

let harness: ReturnType<typeof createReactHarness>
let previousTheme: ReturnType<typeof readThemePreference> = 'light'
afterEach(() => { dismissNotice('card-edge'); dismissNotice('first-install-card'); dismissNotice('language-card'); harness?.cleanup(); if (previousTheme) writeThemePreference(previousTheme) })

it.each(['light', 'dark'] as const)('paints the real notice lower outline and safe-gap shadow in %s theme', async theme => {
  await page.viewport(1000, 700)
  previousTheme = readThemePreference()
  writeThemePreference(theme)
  harness = createReactHarness()
  await harness.render(<><NoticeHost />
    <div style={{ position: 'fixed', inset: 0, background: 'var(--bg)' }}>
      <div data-slot="composer" style={{ position: 'absolute', left: 200, right: 24, bottom: 8, height: 110 }}>
        <textarea aria-label="Message" style={{ width: '100%', height: '100%' }} />
      </div>
    </div>
  </>)
  await act(async () => { notify({ key: 'card-edge', title: '群文件存储空间已满（1.00 GB / 1.00 GB），暂时无法上传新文件。', tier: 'warning', duration: 60_000, action: { label: '管理文件', onClick() {} } }) })
  const card = () => document.querySelector<HTMLElement>('[data-sonner-toast]')!
  const composer = document.querySelector<HTMLElement>('[data-slot="composer"]')!
  await until('card settles at the approved 8px gap', () => !!card() && Math.abs(composer.getBoundingClientRect().top - card().getBoundingClientRect().bottom - 8) < 0.01)
  await document.fonts.ready
  await waitForEntranceSettled(card())
  const box = card().getBoundingClientRect()
  const shot = await page.screenshot({ path: `__screenshots__/notice-card-edge/${theme}.png`, base64: true })
  const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${shot.base64}`)).blob())
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width; canvas.height = bitmap.height
  const context = canvas.getContext('2d')!
  context.drawImage(bitmap, 0, 0)
  const scale = bitmap.width / innerWidth
  const pixel = (x: number, y: number) => [...context.getImageData(Math.floor(x * scale), Math.floor(y * scale), 1, 1).data].slice(0, 3)
  const background = pixel(10, box.bottom)
  const lowerOutline = pixel(box.left + box.width / 2, box.bottom)
  const lowerShadow = pixel(box.left + box.width / 2, box.bottom + 3)
  bitmap.close()
  // The production outline is a half-pixel shadow outside the card's border box.
  // A clip ending exactly at that box deletes it and all shadow below it.
  expect(lowerOutline).not.toEqual(background)
  expect(lowerShadow).not.toEqual(background)
  expect(composer.getBoundingClientRect().top - box.bottom).toBeCloseTo(8, 2)
})

it('persistent notices float as one deck at the top-right under the window-controls lane, page header clear, every dialog over it', async () => {
  await page.viewport(1000, 700)
  previousTheme = readThemePreference()
  harness = createReactHarness()
  const pageClosed = vi.fn(), dialogClosed = vi.fn()
  await harness.render(<><NoticeHost />
    <div style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column', background: 'var(--bg)' }}>
      <div style={{ flex: 1, position: 'relative' }}>
        <header style={{ height: 40, display: 'flex', justifyContent: 'flex-end', alignItems: 'center', padding: '0 12px' }}>
          <button type="button" aria-label="Close page" onClick={pageClosed} style={{ width: 28, height: 28 }} />
        </header>
        <div data-slot="composer" style={{ position: 'absolute', left: 24, right: 24, bottom: 8, height: 110 }} />
      </div>
    </div>
  </>)
  await act(async () => {
    notify({ key: 'first-install-card', title: '导入已有数据', description: '从 Claude Code、Codex 导入记忆、项目规则和工作习惯', ongoing: true, action: { label: '导入', onClick() {} } })
    notify({ key: 'card-edge', title: '群文件存储空间快满了', tier: 'warning', ongoing: true, action: { label: '管理文件', onClick() {} } })
  })
  const cards = () => document.querySelectorAll<HTMLElement>('[data-testid="notice-deck"] .gugu-notice-card')
  expect(cards()).toHaveLength(1)
  expect(cards()[0]!.textContent).toContain('2/2')
  expect(document.querySelector('[data-sonner-toast]')).toBeNull()
  // Floating at the top-right, under the 40px window-controls lane: the page header and its close button stay clear.
  const deck = document.querySelector<HTMLElement>('[data-testid="notice-deck"]')!.getBoundingClientRect()
  const lane = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--titlebar-actions-lane'))
  expect(deck.top).toBeCloseTo(lane + 8, 0)
  expect(innerWidth - deck.right).toBeCloseTo(16, 0)
  const close = document.querySelector<HTMLButtonElement>('[aria-label="Close page"]')!.getBoundingClientRect()
  expect(document.elementFromPoint(close.left + close.width / 2, close.top + close.height / 2)?.getAttribute('aria-label')).toBe('Close page')
  // Paging shows the other one in the same place.
  await clickElement(cards()[0]!.querySelector<HTMLButtonElement>('.gugu-notice-pager button')!)
  expect(cards()[0]!.textContent).toContain('1/2')
  // A settings-style dialog over the deck's very spot (#3501): the dialog's close button wins, by the layer order alone.
  await harness.render(<><NoticeHost />
    <div style={{ position: 'fixed', inset: 0 }} />
    <div role="dialog" style={{ position: 'fixed', inset: '32px 0', zIndex: 'var(--z-settings)', background: 'var(--bg)' }}>
      <button type="button" aria-label="Close settings" onClick={dialogClosed} style={{ position: 'absolute', top: 30, right: 30, width: 32, height: 32 }} />
    </div>
  </>)
  const settingsClose = document.querySelector<HTMLButtonElement>('[aria-label="Close settings"]')!.getBoundingClientRect()
  expect(cards()).toHaveLength(1)
  expect(document.elementFromPoint(settingsClose.left + settingsClose.width / 2, settingsClose.top + settingsClose.height / 2)?.getAttribute('aria-label')).toBe('Close settings')
  await clickElement(document.querySelector<HTMLButtonElement>('[aria-label="Close settings"]')!)
  expect(dialogClosed).toHaveBeenCalledOnce()
})

it('「以后再说」 takes a card off the deck into the bell; the next one shows; the deck goes when none is left', async () => {
  await page.viewport(1000, 700)
  harness = createReactHarness()
  await harness.render(<NoticeHost />)
  await act(async () => {
    notify({ key: 'first-install-card', title: '导入已有数据', ongoing: true, action: { label: '导入', onClick() {} } })
    notify({ key: 'card-edge', title: '新版本已就绪', ongoing: true, action: { label: '重启更新', onClick() {} } })
  })
  const card = () => document.querySelector<HTMLElement>('[data-testid="notice-deck"] .gugu-notice-card')
  expect(card()!.dataset.noticeKey).toBe('card-edge')
  await clickElement(card()!.querySelector<HTMLButtonElement>('[data-notice-close]')!)
  expect(card()!.dataset.noticeKey).toBe('first-install-card')
  expect(card()!.textContent).not.toContain('/2')
  await clickElement(card()!.querySelector<HTMLButtonElement>('[data-notice-close]')!)
  expect(document.querySelector('[data-testid="notice-deck"]')).toBeNull()
})

it('a card that stays up redraws its words in the language the person switches to', async () => {
  await i18n.changeLanguage('zh-CN')
  harness = createReactHarness()
  await harness.render(<NoticeHost />)
  await act(async () => {
    notify({ key: 'language-card', ongoing: true, title: () => i18n.t('firstInstallImport.title', { ns: 'main' }),
      description: () => i18n.t('firstInstallImport.description', { ns: 'main' }),
      action: { label: () => i18n.t('settings.dataImport.action', { ns: 'main' }), onClick() {} } })
  })
  const card = () => document.querySelector<HTMLElement>('[data-notice-key="language-card"]')
  const words = () => [i18n.t('firstInstallImport.title', { ns: 'main' }), i18n.t('firstInstallImport.description', { ns: 'main' }), i18n.t('settings.dataImport.action', { ns: 'main' })]
  await until('the card shows the Chinese words', () => words().every(word => card()?.innerText.includes(word)))
  const chinese = words()
  await act(async () => { await i18n.changeLanguage('en-US') })
  expect(words()).not.toEqual(chinese)
  await until('the same card shows the English words', () => words().every(word => card()?.innerText.includes(word)))
  expect(chinese.some(word => card()!.innerText.includes(word))).toBe(false)
})

it('a short strip is as wide as its words, a long one wraps inside the page, and both keep their words on one line with the icon', async () => {
  await page.viewport(390, 800)
  harness = createReactHarness()
  await harness.render(<><NoticeHost /><div data-slot="composer" style={{ position: 'fixed', left: 12, right: 12, bottom: 34, height: 48 }} /></>)
  const strip = () => document.querySelector<HTMLElement>('[data-sonner-toast]')
  await act(async () => { notify({ key: 'card-edge', title: '链接已复制', tier: 'success', duration: 60_000 }) })
  await until('the short strip is up', () => !!strip()?.textContent?.includes('链接已复制'))
  await waitForEntranceSettled(strip()!)
  const short = strip()!.getBoundingClientRect()
  expect(short.width).toBeLessThan(200)
  expect(short.left + short.width / 2).toBeCloseTo(195, 0)
  await act(async () => { notify({ key: 'card-edge', title: '12 个文件里有 3 个没有上传成功', description: '门店夜景-第七版-给印刷厂的最终文件.mov：超过 100 MB', tier: 'error', duration: 60_000, action: { label: '重试', onClick() {} } }) })
  await until('the long strip is up', () => !!strip()?.textContent?.includes('重试'))
  await waitForEntranceSettled(strip()!)
  const long = strip()!.getBoundingClientRect()
  expect(long.left).toBeGreaterThanOrEqual(11.5)
  expect(long.right).toBeLessThanOrEqual(378.5)
  const left = (selector: string) => strip()!.querySelector<HTMLElement>(selector)!.getBoundingClientRect().left
  expect(left('[data-title]')).toBeCloseTo(left('[data-description]'), 0)
})

it('on a phone the deck hangs under the page header, so Back and the title stay in reach', async () => {
  await page.viewport(390, 800)
  document.documentElement.dataset.phoneRoot = ''
  try {
    harness = createReactHarness()
    await harness.render(<><NoticeHost /><header style={{ position: 'fixed', insetInline: 0, top: 0, height: 52 }}><button type="button" aria-label="Back" style={{ width: 44, height: 44 }} /></header></>)
    await act(async () => { notify({ key: 'card-edge', title: '群文件存储空间快满了', tier: 'warning', ongoing: true, action: { label: '管理文件', onClick() {} } }) })
    const deck = document.querySelector<HTMLElement>('[data-testid="notice-deck"]')!.getBoundingClientRect()
    expect(deck.top).toBeCloseTo(60, 0)
    expect(document.elementFromPoint(20, 20)?.getAttribute('aria-label')).toBe('Back')
  } finally {
    delete document.documentElement.dataset.phoneRoot
  }
})

it('on a phone the card stays under the row the messages page pins below its header', async () => {
  await page.viewport(390, 800)
  document.documentElement.dataset.phoneRoot = ''
  try {
    harness = createReactHarness()
    const shell = (tab: string, atRoot: boolean) => <><NoticeHost /><div style={{ position: 'fixed', inset: 0 }}><NoticeDeckSlot tab={tab} atRoot={atRoot} /></div></>
    await harness.render(shell('chats', true))
    await act(async () => { notify({ key: 'card-edge', title: '群文件存储空间快满了', tier: 'warning', ongoing: true }) })
    const top = () => document.querySelector<HTMLElement>('[data-testid="notice-deck"]')!.getBoundingClientRect().top
    expect(top()).toBeCloseTo(100, 0)
    await harness.render(shell('chats', false))
    expect(top()).toBeCloseTo(60, 0)
    await harness.render(shell('partners', true))
    expect(top()).toBeCloseTo(60, 0)
  } finally {
    delete document.documentElement.dataset.phoneRoot
  }
})

it('on a phone a menu of the shell opens over the card', async () => {
  await page.viewport(390, 800)
  document.documentElement.dataset.phoneRoot = ''
  try {
    harness = createReactHarness()
    await harness.render(<><NoticeHost />
      <div style={{ position: 'fixed', inset: 0 }}><NoticeDeckSlot tab="partners" atRoot />
        <div role="menu" style={{ position: 'fixed', top: 56, right: 12, width: 250, height: 200, zIndex: 'var(--z-menu)', background: 'white' }} />
      </div></>)
    await act(async () => { notify({ key: 'card-edge', title: '群文件存储空间快满了', tier: 'warning', ongoing: true }) })
    const card = document.querySelector<HTMLElement>('.gugu-notice-card')!.getBoundingClientRect()
    expect(document.elementFromPoint(300, card.top + 16)?.getAttribute('role')).toBe('menu')
    expect(document.elementFromPoint(40, card.top + 16)?.closest('.gugu-notice-card')).not.toBeNull()
  } finally {
    delete document.documentElement.dataset.phoneRoot
  }
})
