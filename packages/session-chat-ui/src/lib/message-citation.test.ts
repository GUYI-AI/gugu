// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { mountMessageAnnotations } from './message-citation'

it('shows literal evidence, reveals the same-chat message, and leaves old annotations static', () => {
  const root = document.createElement('div')
  const reveal = vi.fn()
  const base = { number: 1, target: 'Author', comment: 'My comment', promptText: 'Never rendered' }
  const clean = mountMessageAnnotations(root, {
    mine: false, label: 'Reveal', activate: () => reveal,
    annotations: [{ ...base, source: { kind: 'chat', chatId: 'group', messageId: 'row', excerpt: '<b>Exact excerpt</b>' } }, base],
  })
  expect(root.querySelector('b')).toBeNull()
  expect(root.textContent).toBe('<b>Exact excerpt</b>My commentAuthorMy comment')
  const buttons = root.querySelectorAll('button')
  expect(buttons).toHaveLength(1)
  buttons[0]!.click()
  expect(reveal).toHaveBeenCalledOnce()
  clean()
  expect(root.childElementCount).toBe(0)
})
