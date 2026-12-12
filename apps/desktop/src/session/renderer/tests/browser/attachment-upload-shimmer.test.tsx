import { expect, it } from 'vitest'
import '@/components/chat/attachmentUploadOverlay.css'

it('moves the upload shimmer without repainting the background or moving the caption', () => {
  const item = document.createElement('div')
  item.className = 'chat-inline-image--awaiting'
  item.style.cssText = 'width:200px;height:150px'
  const label = item.appendChild(document.createElement('span'))
  label.textContent = 'Uploading'
  document.body.append(item)
  try {
    const animations = item.getAnimations({ subtree: true })
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return expect(animations).toHaveLength(0)
    expect(animations).toHaveLength(1)
    const shimmer = animations[0]!
    expect((shimmer.effect as KeyframeEffect).getKeyframes().every(frame => 'transform' in frame)).toBe(true)
    shimmer.pause()
    const left = label.getBoundingClientRect().left
    const offsets = [0, 0.5].map(fraction => {
      shimmer.currentTime = fraction * Number(shimmer.effect!.getTiming().duration)
      expect(label.getBoundingClientRect().left).toBe(left)
      return new DOMMatrix(getComputedStyle(item, '::before').transform).m41
    })
    expect(offsets).toEqual([-400, -200])
  } finally {
    item.remove()
  }
})
