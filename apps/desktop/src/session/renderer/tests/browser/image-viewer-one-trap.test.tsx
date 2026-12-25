import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { cdp, page } from 'vitest/browser'
import { ImagePreviewProvider } from '@/components/ImagePreviewProvider'
import { AUTOMATION_TEST_IDS as ids } from '@/lib/automationDom'
import { openImageViewer } from '@/lib/imageViewer'
import { until } from '../../../../../../../tests/support/awaitCondition'

// The viewer's own window (an iframe here) shows one picture at a time: a picture opened while one shows replaces it there.
// The replaced viewer is taken down after its close, a timer later, when the newer one already shows. PhotoSwipe traps focus
// with a focusin listener on the window's document; two live viewers hand focus to each other for ever (the renderer hung
// at 100% CPU in photoswipe `_onFocusIn` after a few pictures, 12-19).
it('keeps one viewer and one focus trap in its window, however many pictures replace each other', async () => {
  await page.viewport(1280, 800)
  await cdp().send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  const host = document.body.appendChild(document.createElement('div'))
  const frame = document.body.appendChild(document.createElement('iframe'))
  frame.style.cssText = 'display:block;width:100%;height:700px'
  const doc = frame.contentDocument!
  // Count the focusin listeners on the window's document as they are added and removed.
  let focusin = 0
  for (const [name, step] of [['addEventListener', 1], ['removeEventListener', -1]] as const) {
    const original = doc[name].bind(doc) as (type: string, ...rest: unknown[]) => void
    Object.assign(doc, { [name]: (type: string, ...rest: unknown[]) => { if (type === 'focusin') focusin += step; original(type, ...rest) } })
  }
  vi.stubGlobal('__GUGU_SESSIONPAGE_VIEW_REQUESTS__', {
    openChat: vi.fn(),
    openImageWindow: async () => ({ win: frame.contentWindow, drawn() {}, close: async () => {} }),
  })
  const root = createRoot(host)
  const canvas = new OffscreenCanvas(40, 30)
  canvas.getContext('2d')!.fillRect(0, 0, 40, 30)
  const url = URL.createObjectURL(await canvas.convertToBlob({ type: 'image/png' }))
  const viewers = () => doc.querySelectorAll('.pswp').length
  try {
    await act(async () => root.render(<ImagePreviewProvider>{null}</ImagePreviewProvider>))
    const shown: number[] = [], traps: number[] = []
    for (let picture = 0; picture < 8; picture++) {
      openImageViewer([{ url, size: { width: 40, height: 30 }, alt: `picture ${picture}` }], 0)
      await until(`picture ${picture} shows`, () => doc.querySelector(`[data-testid="${ids.imagePreviewImage}"]`)?.getAttribute('alt') === `picture ${picture}`)
      // The replaced viewer's teardown runs a timer after its close: let it run before counting.
      await new Promise(done => setTimeout(done, 200))
      shown.push(viewers())
      traps.push(focusin)
    }
    expect(shown).toEqual(Array(8).fill(1))
    expect(traps).toEqual(Array(8).fill(traps[0]))
    // Focus moved inside the window lands back in the one viewer, at once (two traps would never let go).
    const outside = doc.body.appendChild(doc.createElement('button'))
    outside.focus()
    expect(doc.querySelector('.pswp')!.contains(doc.activeElement)).toBe(true)
    outside.remove()
  } finally {
    root.unmount()
    frame.remove()
    host.remove()
    URL.revokeObjectURL(url)
    vi.unstubAllGlobals()
    await cdp().send('Emulation.setEmulatedMedia', { features: [] })
  }
})
