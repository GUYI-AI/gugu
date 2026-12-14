// @vitest-environment jsdom
import { createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createReactHarness } from '../../../support/testHarness'

/** When the person's prompts are read: as a surface using them opens, at most once a minute; ❌ as the window is focused. */
const main = vi.hoisted(() => ({ get: vi.fn(async () => ({ items: [], overrides: {} })) }))
vi.mock('../../../../apps/desktop/src/session/renderer/lib/ipc', async (original) => ({ ...await original<object>(), rpc: { promptLibrary: main } }))
vi.mock('../../../../apps/desktop/src/lib/shellIdentity', async (original) => ({ ...await original<object>(), useShellIdentity: () => ({ ownerId: 'me' }) }))

const { usePromptLibrary } = await import('../../../../apps/desktop/src/session/renderer/features/library/prompts/use-prompt-library')
let opened: Array<ReturnType<typeof createReactHarness>> = []
async function open(): Promise<void> {
  const harness = createReactHarness()
  opened.push(harness)
  function Surface() { usePromptLibrary(); return null }
  await harness.render(createElement(Surface))
}
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { for (const harness of opened) harness.cleanup(); opened = []; vi.useRealTimers() })

it('two surfaces open within a minute: one read; the window is focused much later: none; one opened then: one more', async () => {
  await open()
  await open()
  expect(main.get).toHaveBeenCalledTimes(1)
  vi.setSystemTime(Date.now() + 10 * 60_000)
  window.dispatchEvent(new Event('focus'))
  expect(main.get).toHaveBeenCalledTimes(1)
  await open()
  expect(main.get).toHaveBeenCalledTimes(2)
  await open()
  expect(main.get).toHaveBeenCalledTimes(2)
})
