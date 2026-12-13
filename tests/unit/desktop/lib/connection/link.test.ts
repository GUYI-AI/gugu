import { expect, it, vi } from 'vitest'
import { createLink } from '../../../../../apps/desktop/src/lib/connection/link'

function start(online = true) {
  const sign = { expired: false, renewed: () => {} }
  const link = createLink({ online, expired: () => sign.expired, onCredential: (listener) => { sign.renewed = listener } })
  const back = vi.fn(), look = vi.fn(), up = vi.fn()
  link.onBack(back); link.onLook(look); link.onUp(up)
  return { link, sign, back, look, up }
}
const fell = (link: ReturnType<typeof start>['link']) => link.socketEnded(true, link.proofs())

it('an answer of any request after a break is back, once', () => {
  const { link, back, look } = start()
  link.socketOpened(); fell(link)
  expect(link.state()).toBe('unknown')
  link.request()('answered')
  link.request()('answered')
  link.socketOpened()
  expect(link.state()).toBe('up')
  expect([back, look].map(said => said.mock.calls.length)).toEqual([1, 1])
})

it('a request with no answer is a break only while no socket is open', () => {
  const { link } = start()
  link.socketOpened()
  link.request()('failed')
  expect(link.state()).toBe('up')
  link.socketEnded(false, link.proofs())
  link.request()('failed')
  expect(link.state()).toBe('down')
})

it('a request from before the return that fails after it is no new break', () => {
  const { link, back } = start()
  const old = link.request()
  link.os(false); link.os(true)
  old('failed')
  expect(link.state()).toBe('up')
  expect(back).toHaveBeenCalledTimes(1)
})

it('a socket found dead by a heartbeat sent before the last answer leaves the link up', () => {
  const { link, back } = start()
  link.socketOpened()
  const asked = link.proofs()
  link.request()('answered')
  link.socketEnded(true, asked)
  link.socketOpened()
  expect(back).not.toHaveBeenCalled()
})

it('a server that drops every new socket is not a string of returns', () => {
  const { link, back } = start()
  for (let n = 0; n < 50; n += 1) { link.socketOpened(); link.socketEnded(false, link.proofs()) }
  expect(back).not.toHaveBeenCalled()
})

it('an expired sign-in: what renews it hears first, the rest once it is renewed', () => {
  const { link, sign, back, up } = start()
  link.os(false)
  sign.expired = true
  link.os(true)
  expect([up.mock.calls.length, back.mock.calls.length]).toEqual([1, 0])
  link.os(false)
  sign.expired = false; sign.renewed()
  expect(back).not.toHaveBeenCalled()
  link.os(true)
  expect(back).toHaveBeenCalledTimes(1)
})

it('back in the app: nothing while pushes arrive, the screen once while they do not, nothing offline', () => {
  const { link, look, back } = start()
  link.socketOpened()
  link.appReturned()
  expect(look).not.toHaveBeenCalled()
  link.socketEnded(false, link.proofs())
  link.appReturned()
  expect(look).toHaveBeenCalledTimes(1)
  link.os(false)
  link.appReturned()
  expect(look).toHaveBeenCalledTimes(1)
  expect(back).not.toHaveBeenCalled()
})
