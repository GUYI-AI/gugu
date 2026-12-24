import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createNode, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { ReadFailedLine } from '@renderer/lib/ui/read-failed-line'
import '@renderer/index.css'
import '@/styles/tokens.css'

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
afterEach(() => harness.cleanup())

it('says what could not be read in one gray line, its retry after the last word and never a click on what holds it', async () => {
  const retry = vi.fn(), row = vi.fn()
  await renderWithAppProviders(harness, createNode('div', { onClick: row, style: { width: 400 } }, createNode(ReadFailedLine, { message: 'Could not read it.', onRetry: retry })))
  const line = harness.container.querySelector<HTMLElement>('[data-read-failed]')!, button = line.querySelector('button')!
  expect(line.getAttribute('role')).toBe('alert')
  expect(line.textContent).not.toContain('.')
  const words = [...line.querySelectorAll('span')].at(-1)!.getBoundingClientRect(), box = button.getBoundingClientRect()
  expect(Math.abs(box.top - words.top)).toBeLessThan(4)
  expect(box.left).toBeGreaterThan(words.left + 40)
  button.click()
  expect(retry).toHaveBeenCalledOnce()
  expect(row).not.toHaveBeenCalled()
})

it('breaks a long sentence so that its retry is not alone on the last line', async () => {
  await renderWithAppProviders(harness, createNode('div', { style: { width: 330 } }, createNode(ReadFailedLine, { message: '无法读取用量记录：网络连接失败，请检查网络后重试', onRetry: () => {} })))
  const button = harness.container.querySelector('button')!, text = button.closest('span')!
  expect(text.textContent).toBe('无法读取用量记录：网络连接失败，请检查网络Retry')
  expect(button.getBoundingClientRect().top).toBeGreaterThan(text.getBoundingClientRect().top + 10)
  expect(button.getBoundingClientRect().left).toBeGreaterThan(text.getBoundingClientRect().left + 40)
})
