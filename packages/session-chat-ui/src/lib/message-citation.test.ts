// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { mountMessageAnnotations } from './message-citation'

it('shows literal evidence, reveals the same-chat message, and leaves old annotations without a stored excerpt or line locator unquoted', () => {
  const root = document.createElement('div')
  const reveal = vi.fn()
  const base = { number: 1, target: 'Author', comment: 'My comment', promptText: 'Never rendered' }
  const clean = mountMessageAnnotations(root, {
    mine: false, label: 'Reveal', activate: () => reveal,
    annotations: [{ ...base, source: { kind: 'chat', chatId: 'group', messageId: 'row', excerpt: '<b>Exact excerpt</b>' } }, base],
  })
  expect(root.querySelector('b')).toBeNull()
  expect(root.textContent).toBe('<b>Exact excerpt</b>My commentMy comment')
  expect(root.querySelectorAll('[data-citation-frame]')).toHaveLength(1)
  const buttons = root.querySelectorAll('button')
  expect(buttons).toHaveLength(1)
  buttons[0]!.click()
  expect(reveal).toHaveBeenCalledOnce()
  clean()
  expect(root.childElementCount).toBe(0)
})


it('keeps only exact legacy line locators and retains structurally typed targets', () => {
  const root = document.createElement('div')
  const note = { number: 1, comment: 'Words', promptText: 'not a type discriminator' }
  mountMessageAnnotations(root, { mine: true, label: 'Reveal', annotations: [
    { ...note, target: 'Chen' },
    { ...note, target: 'plan.md' },
    { ...note, target: 'plan.md (第 3 行)' },
    { ...note, target: 'plan.md (Line 3 · Lines 5–7)' },
    { ...note, target: 'notes (Line eight)' },
    { ...note, target: 'docs/spec', source: { kind: 'file' } },
    { ...note, target: 'docs/task', source: { kind: 'diff', excerpt: 'Exact diff' } },
  ] })
  expect([...root.querySelectorAll('[data-citation-frame]')].map(quote => quote.textContent)).toEqual([
    'plan.md (第 3 行)', 'plan.md (Line 3 · Lines 5–7)', 'spec', 'taskExact diff',
  ])
  expect(root.querySelectorAll('[data-message-annotation]')).toHaveLength(7)
})
