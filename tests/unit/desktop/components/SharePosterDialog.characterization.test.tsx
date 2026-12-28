// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SharePosterDialog } from '@/components/SharePosterDialog'
import { messageForUser } from '@/lib/userFacingError'
import { clickElement, createReactHarness } from '../../../support/testHarness'

const io = vi.hoisted(() => ({
  poster: vi.fn(), copy: vi.fn(), download: vi.fn(), translate: (key: string) => key,
}))
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: io.translate }),
}))
vi.mock('@/lib/qrCode', () => ({ useQrCode: () => ({ state: 'value', value: 'data:image/png;base64,cXI=' }) }))
vi.mock('@/components/ui/Sheet', () => ({ Sheet: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/components/sharePosterCanvas', () => ({
  createSharePosterCanvas: io.poster, copyPosterToClipboard: io.copy, downloadPoster: io.download,
}))

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  vi.resetAllMocks()
  harness = createReactHarness()
})
afterEach(() => {
  harness.cleanup()
  vi.useRealTimers()
})

async function show(title: string) {
  await harness.render(<SharePosterDialog title={title} subtitle="Subtitle" qrValue="gugu://contact/123" onClose={() => {}} />)
}

it('keeps the newest canvas for preview, copy and download after an earlier render finishes late', async () => {
  const first = Promise.withResolvers<{ toDataURL: () => string }>()
  const second = Promise.withResolvers<{ toDataURL: () => string }>()
  io.poster.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  await show('First')
  await show('Second')
  expect(io.poster.mock.calls.map(([options]) => options.title)).toEqual(['First', 'Second'])
  expect(harness.container.querySelector('img')).toBeNull()

  const newest = { toDataURL: () => 'data:image/png;base64,bmV3' }
  await act(async () => { second.resolve(newest) })
  await act(async () => { first.resolve({ toDataURL: () => 'data:image/png;base64,b2xk' }) })
  expect(harness.container.querySelector('img')?.getAttribute('src')).toBe(newest.toDataURL())

  vi.useFakeTimers()
  io.download.mockResolvedValue({ saved: true })
  const copy = Array.from(harness.container.querySelectorAll('button')).find(button => button.textContent === 'sharing.copyImage')!
  const download = Array.from(harness.container.querySelectorAll('button')).find(button => button.textContent === 'sharing.downloadImage')!
  await clickElement(copy)
  await clickElement(download)
  expect(io.copy).toHaveBeenCalledExactlyOnceWith(newest)
  expect(io.download).toHaveBeenCalledExactlyOnceWith(newest, 'gugu-share.png')
  expect(copy.textContent).toBe('sharing.copied')
  expect(download.textContent).toBe('sharing.downloaded')
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(copy.textContent).toBe('sharing.copyImage')
  expect(download.textContent).toBe('sharing.downloadImage')
})

it('shows a canvas generation failure and keeps export actions disabled', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const error = new Error('Poster render failed')
  io.poster.mockRejectedValueOnce(error)
  await show('Broken poster')

  expect(harness.container.textContent).toContain(messageForUser(error))
  expect(harness.container.querySelector('img')).toBeNull()
  expect(Array.from(harness.container.querySelectorAll('button:disabled')).map(button => button.textContent))
    .toEqual(['sharing.copyImage', 'sharing.downloadImage'])
})
