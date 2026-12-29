// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({ opened: undefined as undefined | ((event: { url: string }) => void) }))
vi.mock('@capacitor/app', () => ({ App: {
  addListener: vi.fn(async (name: string, listener: typeof native.opened) => {
    if (name === 'appUrlOpen') native.opened = listener
    return { remove: vi.fn() }
  }),
} }))

import { iosPlatform } from '../../../../apps/desktop/src/platform/ios'

it('the iPhone app takes the links the system hands it, and keeps one that came before sign-in', async () => {
  const seen: string[] = []
  const failed = vi.fn()
  iosPlatform.watchOpenedLinks!((url) => { seen.push(url) }, failed)
  await vi.waitFor(() => expect(native.opened).toBeTypeOf('function'))
  native.opened!({ url: 'gugu://open/j/?108369' })
  expect(seen).toEqual(['gugu://open/j/?108369'])

  const opened: string[] = [] // the signed-in page subscribes later
  iosPlatform.subscribeOpenedLinks!((url) => { opened.push(url) }, failed)
  expect(opened).toEqual(['gugu://open/j/?108369'])
  expect(failed).not.toHaveBeenCalled()
})
