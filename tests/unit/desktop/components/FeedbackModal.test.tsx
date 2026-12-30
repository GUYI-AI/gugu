// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { i18n } from '@/i18n/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SupportContext } from '@/features/support/supportContext'
import { FeedbackModal } from '@/components/FeedbackModal'
import { clickElement, createReactHarness, renderWithAppProviders } from '../../../support/testHarness'

const fixture = vi.hoisted(() => ({
  load: vi.fn<typeof import('@/lib/feedbackDraft')['loadFeedbackDraft']>(),
  save: vi.fn<typeof import('@/lib/feedbackDraft')['saveFeedbackDraft']>(),
  clear: vi.fn<typeof import('@/lib/feedbackDraft')['clearFeedbackDraft']>(),
  submit: vi.fn<typeof import('@/lib/feedback')['submitFeedbackWithScreenshots']>(),
  diagnostics: vi.fn(() => ({ source: 'test' })),
  fetchVersion: vi.fn(async () => '4.5.6'),
}))

vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('@/lib/feedbackDraft', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/feedbackDraft')>(),
  loadFeedbackDraft: fixture.load,
  saveFeedbackDraft: fixture.save,
  clearFeedbackDraft: fixture.clear,
}))
vi.mock('@/lib/feedback', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/feedback')>(),
  submitFeedbackWithScreenshots: fixture.submit,
  collectFeedbackDiagnostics: fixture.diagnostics,
}))
vi.mock('@/lib/appVersion', async (importOriginal) => {
  const { appVersion } = await importOriginal<typeof import('@/lib/appVersion')>()
  return { appVersion: { ...appVersion, fetch: fixture.fetchVersion } }
})

const screenshot = 'data:image/jpeg;base64,YQ=='
const draftImage = { id: 'saved', name: 'saved.jpg', dataUrl: screenshot }
const attachments = {
  screenshot,
  bundle: new Uint8Array([1, 2, 3]),
  items: [{ kind: 'logs' as const, bytes: 3 }],
}
let harness: ReturnType<typeof createReactHarness>
const onClose = vi.fn()
const toast = vi.fn()

async function openFeedback(withSupport = false, evidence: ComponentProps<typeof FeedbackModal>['attachments'] = attachments) {
  await renderWithAppProviders(
    harness,
    <SupportContext.Provider value={withSupport ? { serviceId: 'support', chatId: null, questions: [], feedback: [] } : null}>
      <FeedbackModal context={{ turn: { id: 'turn-1' } }} attachments={evidence} onClose={onClose} />
    </SupportContext.Provider>,
    { toast },
  )
}

function button(key: string): HTMLButtonElement {
  const element = Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
    .find((element) => element.getAttribute('aria-label') === key || element.textContent === key)
  if (!element) throw new Error(`Missing feedback button ${key}`)
  return element
}

async function typeDescription(value: string) {
  const field = document.querySelector('textarea')
  if (!field) throw new Error('Missing feedback description')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  fixture.load.mockResolvedValue({ content: 'Saved description', images: [draftImage] })
  fixture.save.mockResolvedValue(undefined)
  fixture.clear.mockResolvedValue(undefined)
  fixture.submit.mockResolvedValue(undefined)
  harness = createReactHarness()
})

afterEach(() => { harness.cleanup() })

describe('feedback draft and submission', () => {
  it('reopens a draft and saves only its own screenshots when closed', async () => {
    await openFeedback()
    expect(document.querySelector('textarea')?.value).toBe('Saved description')
    expect(document.querySelector('img[alt="window.jpg"]')).toBeTruthy()
    expect(document.querySelector('img[alt="saved.jpg"]')).toBeTruthy()
    await typeDescription('Updated description')

    await clickElement(button('feedback.close'))
    expect(fixture.save).toHaveBeenCalledExactlyOnceWith('user-1', {
      content: 'Updated description',
      images: [draftImage],
    })
    expect(onClose).toHaveBeenCalledOnce()
    expect(fixture.submit).not.toHaveBeenCalled()
  })

  it('discards the draft on cancel', async () => {
    await openFeedback()
    await clickElement(button('feedback.cancel'))
    expect(fixture.clear).toHaveBeenCalledExactlyOnceWith('user-1')
    expect(fixture.save).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('shows the support reply destination once on the thank-you screen, including before the first DM exists', async () => {
    await openFeedback(true)
    await clickElement(button('feedback.submit'))
    expect(fixture.submit).toHaveBeenCalledOnce()
    expect(toast).not.toHaveBeenCalled()
    expect(document.querySelector('[data-testid="feedback-thanks"]')?.textContent).toContain('feedback.thanks.reply')
    await clickElement(button('feedback.thanks.done'))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('keeps only the selected picture when collection failed and never reads the device snapshot', async () => {
    await openFeedback(false, 'failed')
    const list = document.querySelector('[data-testid="feedback-attachments"]')!
    expect(list.textContent).toContain('feedback.attachments.failed')
    expect(list.textContent).not.toContain('feedback.attachments.device')
    expect(list.querySelector('[data-sent], [aria-label="feedback.attachments.off"]')).toBeNull()
    await clickElement(button('feedback.submit'))

    const [report] = fixture.submit.mock.calls[0]!
    expect(report.diagnostics).toEqual({})
    expect(report.screenshots.map(file => file.name)).toEqual(['saved.jpg'])
    expect(fixture.diagnostics).not.toHaveBeenCalled()
  })

  it('offers the device snapshot when the platform has no attachment collector', async () => {
    await openFeedback(false, null)
    expect(document.querySelectorAll('[data-sent="true"]')).toHaveLength(1)
    expect(button('feedback.attachments.off')).toBeTruthy()
    await clickElement(button('feedback.submit'))

    const [report] = fixture.submit.mock.calls[0]!
    expect(report.diagnostics).toEqual({ source: 'test' })
    expect(report.screenshots.map(file => file.name)).toEqual(['saved.jpg'])
  })

  it('omits a bundle with no listed contents after trimming', async () => {
    await openFeedback(false, { ...attachments, items: [] })
    expect(document.querySelectorAll('[data-sent="true"]')).toHaveLength(1)
    await clickElement(button('feedback.submit'))
    const [report] = fixture.submit.mock.calls[0]!
    expect(report.screenshots.map(file => file.name)).toEqual(['window.jpg', 'saved.jpg'])
  })

  it('sends the listed diagnostics and pictures by default', async () => {
    await openFeedback()
    expect(document.querySelectorAll('[data-sent="true"]')).toHaveLength(2)
    await clickElement(button('feedback.submit'))

    const [report] = fixture.submit.mock.calls[0]!
    expect(report.diagnostics).toEqual({ source: 'test' })
    expect(report.screenshots.map(file => file.name)).toEqual(['window.jpg', 'saved.jpg', 'diagnostics.json.gz'])
  })

  it('keeps screenshots and version while omitting diagnostics when the switch is off', async () => {
    await openFeedback()
    await clickElement(button('feedback.attachments.off'))
    expect(document.querySelectorAll('[data-sent="false"]')).toHaveLength(2)
    await clickElement(button('feedback.submit'))

    expect(fixture.submit).toHaveBeenCalledOnce()
    const [report] = fixture.submit.mock.calls[0]!
    expect(report).toMatchObject({ userId: 'user-1', content: 'Saved description', module: 'turn', appVersion: '4.5.6', diagnostics: {} })
    expect(report.screenshots.map((file) => file.name)).toEqual(['window.jpg', 'saved.jpg'])
    expect(fixture.diagnostics).not.toHaveBeenCalled()
    expect(fixture.clear).toHaveBeenCalledExactlyOnceWith('user-1')
    expect(toast).toHaveBeenCalledWith('feedback.submitted', 'success')
    expect(document.querySelector('[data-testid="feedback-thanks"]')).toBeTruthy()
    expect(document.body.textContent).not.toContain('feedback.thanks.reply')
    expect(onClose).not.toHaveBeenCalled()
  })
})

it.each([
  ['en-US', 'Could not connect. Check your network and try again.'],
  ['zh-CN', '网络连接失败，请检查网络后重试'],
])('translates a failed report submission and keeps the draft: %s', async (locale, expected) => {
  await i18n.changeLanguage(locale)
  fixture.submit.mockRejectedValueOnce(new Error('TypeError: Failed to fetch'))
  await openFeedback()
  await clickElement(button('feedback.submit'))
  expect(toast).toHaveBeenCalledWith(expected, 'error')
  expect(fixture.clear).not.toHaveBeenCalled()
  expect(document.querySelector('textarea')?.value).toBe('Saved description')
})
