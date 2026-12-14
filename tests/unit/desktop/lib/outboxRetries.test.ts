import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createOutbox, type Outbox } from '../../../../apps/desktop/src/lib/outbox/core'
import { link } from '../../../../apps/desktop/src/lib/connection/link'
import { freshLink } from '../../../support/freshLink'
import { fakeAccount, memoryStorage } from '../store/chatOutboxHarness'

/**
 * The owner's rule for every write (2026-11-19): sent again after about 1, 4 and 15 s, then shown as not sent; from then
 * on it goes again by itself only when the link is back, its target is ready, at the next start, or once when a backend
 * that did not take it serves something.
 */
let storage = memoryStorage()
let box: Outbox
/** When each try went, in seconds. */
let tries: number[] = []
let begun = 0
let answers = false
let refusal: Error
const open = () => {
  box = createOutbox({ storage, account: fakeAccount('me') })
  box.register({ name: 'note', lane: () => 'notes', async send() {
    tries.push((Date.now() - begun) / 1_000)
    if (!answers) throw refusal
  } })
}
const write = () => box.enqueue('note', { text: 'hi' }, { id: 'n1' })
const wait = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1_000)
const state = () => box.items()[0]?.state

beforeEach(() => {
  vi.useFakeTimers()
  freshLink()
  storage = memoryStorage(); tries = []; begun = Date.now(); answers = false; refusal = new TypeError('Failed to fetch')
  open()
})
afterEach(() => { box.dispose(); vi.useRealTimers() })

it('three more tries, 1, 4 and 15 s apart, then not sent, and no timer tries it again', async () => {
  await write()
  await wait(19.9)
  expect(tries).toEqual([0, 1, 5])
  expect(state()).toBe('waiting')
  await wait(0.2)
  expect(tries).toEqual([0, 1, 5, 20])
  expect(state()).toBe('failed')
  await wait(600)
  expect(tries).toHaveLength(4)
})

it('shows as not sent in the same time with the link down, and goes once it is back', async () => {
  link.os(false)
  await write()
  await wait(20.1)
  expect(tries).toEqual([0, 1, 5, 20])
  expect(state()).toBe('failed')
  answers = true
  link.os(true)
  await wait(0)
  expect(tries).toHaveLength(5)
  expect(box.items()).toEqual([])
})

it('back while a try is waited for: one goes at once, and the next is a whole step after it', async () => {
  await write()
  await wait(3)
  expect(tries).toEqual([0, 1])
  link.os(false); link.os(true)
  await wait(10)
  expect(tries).toEqual([0, 1, 3, 4])
  expect(state()).toBe('failed')
})

it('closed while a try is waited for: it goes at the next start', async () => {
  await write()
  await wait(2)
  box.dispose()
  answers = true
  open()
  await wait(0)
  expect(tries).toEqual([0, 1, 2])
  expect(box.items()).toEqual([])
})

it('not taken by the backend: goes once when it next serves anything, and not again if that fails too', async () => {
  refusal = Object.assign(new Error('upstream'), { status: 503 })
  await write()
  await wait(20.1)
  expect(state()).toBe('failed')
  link.request()('answered') // another 5xx, or a refusal: the backend is not known to work
  await wait(1)
  expect(tries).toHaveLength(4)
  for (let n = 0; n < 5; n += 1) { link.request()('served'); await wait(1) }
  expect(tries).toHaveLength(5)
  expect(state()).toBe('failed')
  // A return gives it its try, and one more on the next success.
  link.os(false); link.os(true)
  await wait(1)
  expect(tries).toHaveLength(6)
  answers = true
  link.request()('served'); link.request()('served')
  await wait(0)
  expect(tries).toHaveLength(7)
  expect(box.items()).toEqual([])
})

it('refused by the server: shown at once, and no success of another request sends it again', async () => {
  refusal = Object.assign(new Error('no'), { status: 403 })
  await write()
  await wait(0)
  expect(state()).toBe('failed')
  link.request()('served')
  await wait(600)
  expect(tries).toEqual([0])
})

it('while its tries are still going, a success hurries none', async () => {
  await write()
  await wait(2)
  link.request()('served')
  await wait(1)
  expect(tries).toEqual([0, 1])
})

it('its target is a computer that did not answer: no success of the backend sends it again', async () => {
  box.register({ name: 'input', lane: () => 'inputs', send: () => { tries.push(0); return Promise.reject(new Error('computer off')) },
    failure: () => ({ reason: 'unreachable', message: 'computer off' }) })
  await box.enqueue('input', { text: 'hi' }, { id: 'n1' })
  await wait(20.1)
  expect(tries).toHaveLength(4)
  expect(state()).toBe('failed')
  link.request()('served')
  await wait(1)
  expect(tries).toHaveLength(4)
})
