import { JSDOM } from 'jsdom'
import { createInstance } from 'i18next'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { I18nextProvider } from 'react-i18next'
import { afterEach, expect, it, vi } from 'vitest'
import { ShellErrorFeedback } from '@/components/ShellErrorFeedback'
import en from '@/i18n/locales/en-US/main'
import zh from '@/i18n/locales/zh-CN/main'
import enCommon from '@/i18n/locales/en-US/common'
import zhCommon from '@/i18n/locales/zh-CN/common'

const f = vi.hoisted(() => ({ send: vi.fn(), warn: vi.fn() }))
vi.mock('@/lib/appVersion', () => ({ appVersion: { fetch: async () => '0.3.23' } }))
vi.mock('@/lib/supabase', () => ({ getCurrentAuthUserId: async () => 'fixture' }))
vi.mock('@/lib/diagnostics/feedback', () => ({ submitFeedback: f.send }))
vi.mock('@/lib/log', () => ({ rendererLogger: () => ({ warn: f.warn }) }))
afterEach(() => { vi.unstubAllGlobals(); f.send.mockReset(); f.warn.mockReset() })

async function submit(language: string, error: Error) {
  const dom = new JSDOM('<!doctype html><main></main>')
  const root = createRoot(dom.window.document.querySelector('main')!)
  vi.stubGlobal('window', dom.window)
  vi.stubGlobal('document', dom.window.document)
  vi.stubGlobal('HTMLElement', dom.window.HTMLElement)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const i18n = createInstance()
  await i18n.init({ lng: language, defaultNS: 'main', resources: {
    'en-US': { main: en, common: enCommon },
    'zh-CN': { main: zh, common: zhCommon },
  } })
  f.send.mockRejectedValueOnce(error)
  const body = dom.window.document.body
  try {
    await act(async () => root.render(<I18nextProvider i18n={i18n}>
      <ShellErrorFeedback error={new Error('synthetic render error')} caught={{ stack: '', time: '2026-01-01T00:00:00Z' }} userId="fixture" os="android" />
    </I18nextProvider>))
    await act(async () => body.querySelector('button')!.click())
    expect(f.send).toHaveBeenCalledOnce()
    expect(body.querySelector('button')?.disabled).toBe(false)
    return body.querySelector('[role="status"]')?.textContent
  } finally {
    await act(async () => root.unmount())
    dom.window.close()
  }
}

it.each([['zh-CN', zhCommon.errors.offline], ['en-US', enCommon.errors.offline]])('uses localized network copy, with a private diagnostic: %s', async (locale, expected) => {
  expect(await submit(locale, new Error('TypeError: Failed to fetch'))).toBe(expected)
  expect(f.warn).toHaveBeenCalledWith({ message: 'TypeError: Failed to fetch' }, 'error summary delivery failed')
})

it('does not expose an unrecognized backend response in the page or the log', async () => {
  const marker = 'private message /synthetic/path token=fictional'
  expect(await submit('en-US', new Error(marker))).toContain(en.errorBoundary.shell.feedbackFailed)
  expect(JSON.stringify(f.warn.mock.calls)).not.toContain(marker)
})
