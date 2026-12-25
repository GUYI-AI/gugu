import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { ExpertAvatar } from '@/components/ExpertAvatar'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'

const expert = { id: 'local-expert', name: 'Ada', slug: null, avatar: null }

it('uses a stable agent face without a picture and the market illustration for a known slug', async () => {
  const harness = createReactHarness()
  try {
    const picture = () => harness.container.querySelector<HTMLImageElement>('[data-expert-avatar] img')
    await harness.render(<ExpertAvatar expert={expert} size={32} />)
    expect(picture()?.dataset.face).toBe('agent')
    const url = picture()!.src
    await harness.render(<ExpertAvatar expert={{ ...expert, name: 'Grace' }} size={32} />)
    expect(picture()?.src).toBe(url)
    expect(picture()?.alt).toBe('Grace')
    await harness.render(<ExpertAvatar expert={{ ...expert, slug: 'cr' }} size={32} />)
    await vi.waitFor(() => expect(picture()?.dataset.face).toBe('picture'))
    expect(picture()?.src).not.toBe(url)
    expect(picture()?.getBoundingClientRect().width).toBe(32)
  } finally { harness.cleanup() }
})

it('prefers a saved picture, shows an unavailable slot on error and recovers on a new picture', async () => {
  const harness = createReactHarness()
  const warning = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const avatar = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"/>')
    const draw = (url: string) => harness.render(<ExpertAvatar expert={{ ...expert, slug: 'bd', avatar: url }} size={32} />)
    await draw(avatar)
    const image = harness.container.querySelector('img')!
    expect(image.getAttribute('src')).toBe(avatar)
    const drag = new DragEvent('dragstart', { bubbles: true, cancelable: true })
    image.dispatchEvent(drag)
    expect(image.draggable && !drag.defaultPrevented).toBe(false)
    await act(async () => { image.dispatchEvent(new Event('error')) })
    expect(harness.container.querySelector('[data-avatar-error]')?.getBoundingClientRect().width).toBe(32)
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('failed to load canonical avatar'))
    await draw(avatar + '#new')
    expect(harness.container.querySelector('img')?.getAttribute('src')).toBe(avatar + '#new')
    expect(harness.container.querySelector('[data-avatar-error]')).toBeNull()
  } finally { warning.mockRestore(); harness.cleanup() }
})
