import { JSDOM } from 'jsdom'
import { createInstance } from 'i18next'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { I18nextProvider } from 'react-i18next'
import { afterEach, expect, it, vi } from 'vitest'
import { useTranslation } from 'react-i18next'
import { CrashFeedback } from '@/components/CrashFeedback'
import { crashFeedbackCopy } from '@/components/crashFeedbackCopy'
import en from '@/i18n/locales/en-US/main'
import zh from '@/i18n/locales/zh-CN/main'
import enCommon from '@/i18n/locales/en-US/common'
import zhCommon from '@/i18n/locales/zh-CN/common'

const f = vi.hoisted(() => ({ send: vi.fn(), warn: vi.fn() }))
vi.mock('@/lib/diagnostics/crashReport', () => ({ buildCrashReport: async () => ({ content: 'fixture', appVersion: '0.3.23', diagnostics: {} }) }))
vi.mock('@/lib/supabase', () => ({ getCurrentAuthUserId: async () => 'fixture' }))
vi.mock('@/lib/diagnostics/feedback', () => ({ submitFeedback: f.send }))
vi.mock('@/lib/log', () => ({ rendererLogger: () => ({ warn: f.warn }) }))
afterEach(() => { vi.unstubAllGlobals(); f.send.mockReset(); f.warn.mockReset() })

function Feedback() {
  const { t } = useTranslation('main')
  return <CrashFeedback crash={{ error: new Error('synthetic render error'), componentStack: '', time: '2026-01-01T00:00:00Z', boundary: 'shell', attempt: 0 }} userId="fixture" copy={crashFeedbackCopy(t)} />
}

async function submit(language: string, error?: Error) {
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
  if (error) f.send.mockRejectedValueOnce(error)
  else f.send.mockResolvedValueOnce(undefined)
  const body = dom.window.document.body
  try {
    await act(async () => root.render(<I18nextProvider i18n={i18n}>
      <Feedback />
    </I18nextProvider>))
    await act(async () => body.querySelector('button')!.click())
    expect(f.send).toHaveBeenCalledOnce()
    expect(body.querySelector('button')?.disabled).toBe(!error)
    return { status: body.querySelector('[role="status"]')?.textContent, button: body.querySelector('button')?.textContent }
  } finally {
    await act(async () => root.unmount())
    dom.window.close()
  }
}

it.each([
  ['zh-CN', "网络没连上，报告没发出去。联网后再发一次。"],
  ['en-US', "You're offline, so the report wasn't sent. Send it again once you're back online."],
])('uses the summary-specific offline copy, with a private diagnostic: %s', async (locale, expected) => {
  expect((await submit(locale, new Error('TypeError: Failed to fetch'))).status).toBe(expected)
  expect(f.warn).toHaveBeenCalledWith({ message: 'TypeError: Failed to fetch' }, 'error report delivery failed')
})

it.each([
  ['zh-CN', "报告没发出去，请稍后再发一次。"],
  ['en-US', "The report wasn't sent. Please send it again later."],
])('uses the service-failure copy without exposing a backend response: %s', async (locale, expected) => {
  const marker = 'private message /synthetic/path token=fictional'
  expect((await submit(locale, new Error(marker))).status).toBe(expected)
  expect(JSON.stringify(f.warn.mock.calls)).not.toContain(marker)
})

it.each([['zh-CN', '已发送'], ['en-US', 'Sent']])('leaves the successful button disabled with no sentence punctuation: %s', async (locale, expected) => {
  expect(await submit(locale)).toEqual({ status: undefined, button: expected })
})
