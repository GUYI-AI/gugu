import { expect, it, vi } from 'vitest'
import { until, waitForEntranceSettled } from '../../../../../../../tests/support/awaitCondition'

it('cannot read the 0.96× starting box before the entrance animation exists', async () => {
  const menu = document.createElement('div')
  const rules = document.createElement('style')
  // Freeze the same ordering as Base UI: the starting style can be committed before the animation exists.
  rules.textContent = '.entrance-proof { width: 300px } .entrance-proof[data-starting-style] { transform: scale(.96) }'
  menu.className = 'entrance-proof'
  menu.setAttribute('data-starting-style', '')
  document.head.append(rules)
  document.body.append(menu)
  try {
    expect(menu.getBoundingClientRect().width).toBe(288)
    expect(menu.getAnimations()).toHaveLength(0)
    const reading = waitForEntranceSettled(menu).then(() => menu.getBoundingClientRect().width)
    await Promise.resolve()
    await Promise.resolve()
    expect.soft(await Promise.race([reading, Promise.resolve('waiting')])).toBe('waiting')

    const motion = menu.animate([{ transform: 'scale(.96)' }, { transform: 'scale(1)' }], 250)
    motion.pause()
    motion.currentTime = 0
    const animations = vi.spyOn(menu, 'getAnimations')
    menu.removeAttribute('data-starting-style')
    await until('the helper sees a registered animation that has not finished', () => animations.mock.calls.length > 0)
    expect.soft(await Promise.race([reading, Promise.resolve('waiting')])).toBe('waiting')
    motion.finish()
    expect(await reading).toBe(300)
  } finally {
    menu.remove()
    rules.remove()
  }
})
