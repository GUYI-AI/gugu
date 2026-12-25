/** @@@pull-to-refresh on a phone page: pulled down from the top, what the page shows is read again. */
import { act } from 'react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { link } from '@/lib/connection/link'
import { replica, useReplica, valueOf } from '@/lib/replica'
import { PullToRefresh } from '@/mobile/PullToRefresh'
import '@renderer/index.css'
import '@/styles/tokens.css'

let reads = 0
let broken = false
const local = replica({ name: 'test:pull-local', scope: 'device', read: async () => { if (broken) throw new Error('nope'); return `read ${++reads}` } })
const remote = replica({ name: 'test:pull-remote', scope: 'device', networkMode: 'online', read: async () => { if (link.state() === 'down') throw new Error('unreachable'); return `read ${++reads}` } })

const never = replica({ name: 'test:pull-never', scope: 'device', read: async (): Promise<string> => { throw new Error('not on a phone') } })

function Page({ model }: { model: typeof local }) {
  useReplica(never, [])
  return (
    <div data-testid="scroll" style={{ height: 300, overflowY: 'auto' }}>
      <PullToRefresh />
      <p data-testid="value">{valueOf(useReplica(model, []))}</p>
      <div style={{ height: 900 }} />
    </div>
  )
}

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness(); reads = 0; broken = false })
afterEach(async () => { await act(async () => { link.os(true) }); harness.cleanup(); await local.reset(); await remote.reset() })

const scroll = () => harness.container.querySelector<HTMLElement>('[data-testid="scroll"]')!
const value = () => harness.container.querySelector('[data-testid="value"]')!.textContent
const pull = () => harness.container.querySelector<HTMLElement>('.gg-pull')!

async function open(model: typeof local) {
  await page.viewport(390, 844)
  setLocalePreference('zh-CN')
  await renderWithAppProviders(harness, <LocalizationProvider><Page model={model} /></LocalizationProvider>)
  await until('the first read shows', () => value() === 'read 1')
}

/** A finger from (100, 40), moved by (dx, dy) and lifted. Returns whether the move was kept from the browser. */
async function drag(dx: number, dy: number): Promise<boolean> {
  const target = harness.container.querySelector('[data-testid="value"]')!
  const at = (x: number, y: number) => new Touch({ identifier: 1, target, clientX: x, clientY: y })
  const send = (type: string, point: Touch) => {
    const event = new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [point], changedTouches: [point] })
    target.dispatchEvent(event)
    return event.defaultPrevented
  }
  let kept = false
  await act(async () => {
    send('touchstart', at(100, 40))
    kept = send('touchmove', at(100 + dx, 40 + dy))
    send('touchend', at(100 + dx, 40 + dy))
  })
  return kept
}

it('a pull from the top reads the page again and closes', async () => {
  await open(local)
  expect(getComputedStyle(pull()).display).toBe('none')
  expect(await drag(4, 140)).toBe(true)
  await until('the second read shows', () => value() === 'read 2')
  await until('the pull closed', () => pull().dataset.phase === 'idle')
})

it('a reading that had nothing before the pull does not make it a failed one', async () => {
  await open(local)
  await until('the other reading has failed', () => never.entries().some((entry) => entry.reading.state === 'error'))
  await drag(0, 140)
  await until('the second read shows', () => value() === 'read 2')
  await until('the pull closed', () => pull().dataset.phase === 'idle')
  expect(pull().textContent).toBe('')
})

it('a short pull, a sideways move and a page scrolled down read nothing', async () => {
  await open(local)
  await drag(0, 60)
  expect(await drag(120, 30)).toBe(false)
  scroll().scrollTop = 200
  expect(await drag(0, 200)).toBe(false)
  expect(pull().dataset.phase).toBe('idle')
  expect(reads).toBe(1)
})

it('a failed read is said where the page was pulled, then the pull closes', async () => {
  await open(local)
  broken = true
  await drag(0, 140)
  await until('the failure is said', () => pull().textContent === '刷新失败')
  expect(value()).toBe('read 1')
  await until('the pull closed', () => pull().dataset.phase === 'idle')
})

it('with the link down the pull says it failed instead of waiting', async () => {
  await open(remote)
  await act(async () => { link.os(false) })
  await drag(0, 140)
  await until('the failure is said', () => pull().textContent === '刷新失败')
  expect(value()).toBe('read 1')
  await until('the pull closed', () => pull().dataset.phase === 'idle')
})
