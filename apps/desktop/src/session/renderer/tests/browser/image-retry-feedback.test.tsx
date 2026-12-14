import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { cdp, page } from 'vitest/browser'
import { ImagePreviewProvider } from '@/components/ImagePreviewProvider'
import { ToastContext } from '@/components/toastContext'
import { unreadableHolder, type UnreadableHolder } from '@/lib/fileHost'
import { createImageRead } from '@/lib/files/imageRead'
import { openImageViewer } from '@/lib/imageViewer'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'

vi.mock('@/lib/fileHost', async original => ({ ...await original<object>(), unreadableHolder: vi.fn() }))

it.each(['opens', 'fails again'])('ignores the first read’s late diagnosis when the retry %s', async outcome => {
  await cdp().send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const toast = vi.fn()
  const first = Promise.withResolvers<UnreadableHolder | null>()
  const holder = { machine: 'Current', deviceId: 'device', itemId: 'photo' }
  vi.mocked(unreadableHolder).mockReset().mockReturnValueOnce(first.promise).mockResolvedValue(holder)
  const image = createImageRead(vi.fn(async () => {
    if (outcome === 'fails again') throw new Error('second read failed')
    const canvas = new OffscreenCanvas(40, 30)
    canvas.getContext('2d')!.fillRect(0, 0, 40, 30)
    return canvas.convertToBlob()
  }).mockRejectedValueOnce(new Error('first read failed')))
  const retry = () => document.querySelector<HTMLButtonElement>('.gg-image-viewer__read button')
  const reason = () => document.querySelector('.gg-image-viewer__read')?.textContent
  try {
    await act(async () => root.render(<ToastContext.Provider value={{ toast }}><ImagePreviewProvider>{null}</ImagePreviewProvider></ToastContext.Provider>))
    openImageViewer([{ url: '', alt: 'picture', preview: async () => { throw new Error('no thumbnail') },
      full: image.load, resource: { kind: 'file', target: { kind: 'file', itemId: 'photo' } } }])
    await until('retry while the holder check is pending', () => !!retry() && vi.mocked(unreadableHolder).mock.calls.length === 1)
    await page.elementLocator(retry()!).click()
    if (outcome === 'opens') {
      await until('retried original appears', () => document.querySelector<HTMLImageElement>('img.pswp__img')?.naturalWidth === 40 && !retry())
    } else {
      await until('current holder is named', () => !!reason()?.includes('Current'))
    }
    await act(async () => {
      first.resolve(outcome === 'opens' ? null : { ...holder, machine: 'First' })
      await first.promise
    })
    expect(toast).not.toHaveBeenCalled()
    if (outcome === 'fails again') expect(reason()).toContain('Current')
  } finally {
    root.unmount()
    image.release()
    host.remove()
    await cdp().send('Emulation.setEmulatedMedia', { features: [] })
  }
})
