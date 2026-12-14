// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { createReactHarness } from '../../../support/testHarness'
import { useHolderBack } from '@/lib/fileHost'

const device = vi.hoisted(() => ({ status: 'online', read: vi.fn() }))
vi.mock('@/store/devicesContext', async original => ({ ...await original<object>(),
  useDevicesStore: () => ({ devices: [{ device_id: 'box', status: device.status }] }),
}))
vi.mock('@/lib/fileAccess', async original => ({ ...await original<object>(), fileMetadata: device.read }))

const ready = (host = 'box', online = true) => ({ status: 'ready', revision: { source: 'local', host_device_id: host, host_online: online } })
const back = vi.fn()
const off = { deviceId: 'box', itemId: 'notes' }
function Waiting({ holder }: { holder: Parameters<typeof useHolderBack>[0] }) {
  useHolderBack(holder, back)
  return null
}
let harness: ReturnType<typeof createReactHarness>
afterEach(() => {
  harness.cleanup()
  device.status = 'online'
  device.read.mockReset()
  back.mockReset()
})

it('checks the file once if the offline answer arrives after the device came back', async () => {
  harness = createReactHarness()
  device.status = 'offline'
  await harness.render(createElement(Waiting, { holder: null }))
  device.status = 'online'
  await harness.render(createElement(Waiting, { holder: null }))
  device.read.mockResolvedValue(ready())
  await harness.render(createElement(Waiting, { holder: off }))
  await harness.render(createElement(Waiting, { holder: { ...off } }))
  expect(back).toHaveBeenCalledOnce()
  expect(device.read).toHaveBeenCalledExactlyOnceWith('notes')
})

it.each(['offline', 'moved', 'failed'])('does not trust cached online status: %s', async mode => {
  harness = createReactHarness()
  if (mode === 'failed') device.read.mockRejectedValue(new Error('busy'))
  else device.read.mockResolvedValue(mode === 'moved' ? ready('elsewhere') : ready('box', false))
  await harness.render(createElement(Waiting, { holder: off }))
  await harness.render(createElement(Waiting, { holder: { ...off } }))
  expect(device.read).toHaveBeenCalledOnce()
  expect(back).not.toHaveBeenCalled()
})

it.each(['closed', 'outdated'])('ignores a late confirmation: %s', async mode => {
  harness = createReactHarness()
  const reply = Promise.withResolvers<unknown>()
  device.read.mockReturnValue(reply.promise)
  await harness.render(createElement(Waiting, { holder: off }))
  await harness.render(createElement(Waiting, { holder: mode === 'closed' ? null : { ...off, outdated: true } }))
  await act(async () => { reply.resolve(ready()) })
  expect(device.read).toHaveBeenCalledOnce()
  expect(back).not.toHaveBeenCalled()
})

it('still resumes on the ordinary offline-to-online transition without an extra lookup', async () => {
  harness = createReactHarness()
  device.status = 'offline'
  await harness.render(createElement(Waiting, { holder: off }))
  device.status = 'online'
  await harness.render(createElement(Waiting, { holder: off }))
  expect(back).toHaveBeenCalledOnce()
  expect(device.read).not.toHaveBeenCalled()
})
