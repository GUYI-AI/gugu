import { expect, it, vi } from 'vitest'
import { createNode, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { Markdown } from '@/components/markdown/Markdown'
import { platform } from '@/platform'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'

const picture = new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"/>'], { type: 'image/svg+xml' })

it('rereads a web picture after a network failure only when it comes back into view', async () => {
  const harness = createReactHarness()
  try {
    const url = 'https://pics.example.org/' + crypto.randomUUID() + '.png'
    const get = vi.spyOn(platform, 'fetchWebImage').mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue(picture)
    const root = harness.container
    root.style.cssText = 'height:300px; width:480px; overflow:auto'
    const content = '![demo](' + url + ')\n\n' + 'below\n\n'.repeat(100)
    const render = () => renderWithAppProviders(harness, createNode(Markdown, { trust: 'chat', content }))
    await render()
    await until('the picture failed', () => !!root.querySelector('[data-picture=failed]'))
    const box = root.querySelector<HTMLElement>('.gg-md-picture')!
    await render()
    expect(get).toHaveBeenCalledOnce()
    root.scrollTop = root.scrollHeight
    await new Promise<void>(resolve => {
      const observer = new IntersectionObserver(entries => {
        if (entries.at(-1)?.isIntersecting) return
        observer.disconnect()
        resolve()
      }, { rootMargin: '400px 0px' })
      observer.observe(box)
    })
    expect(get).toHaveBeenCalledOnce()
    root.scrollTop = 0
    await until('the same picture has decoded', () => !!box.querySelector('img')?.naturalWidth)
    expect(get).toHaveBeenCalledTimes(2)
  } finally { harness.cleanup() }
})
