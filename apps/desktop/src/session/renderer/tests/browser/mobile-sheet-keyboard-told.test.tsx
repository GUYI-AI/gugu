import { createRoot, type Root } from 'react-dom/client'
import { flushSync } from 'react-dom'
import type { ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { AddFriendContent } from '@/components/chat/chatList/PlusMenu'
import { ChatBottomDock } from '@/components/chat/ChatBottomDock'
import { CreateGroupChatSheet } from '@/components/CreateGroupChatModal'
import { Sheet } from '@/components/ui/Sheet'
import { PhoneViewportShell } from '@/mobile/PhoneViewportShell'
import { until, waitForEntranceSettled } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n'
import '@/i18n/registerContactsCatalog'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'

// The app: the native shell reports the keyboard and never resizes the WebView (@@@keyboard-told-to-page). Native only
// once the modules are loaded: the rest of the app would reach for native plugins that are not here.
const native = vi.hoisted(() => ({ on: false }))
vi.mock('@capacitor/core', async (original) => {
  const actual = await original<typeof import('@capacitor/core')>()
  return { ...actual, Capacitor: new Proxy(actual.Capacitor, { get: (target, key, receiver) =>
    key === 'isNativePlatform' ? () => native.on : Reflect.get(target, key, receiver) }) }
})
vi.mock('@/platform', async (original) => {
  const actual = await original<typeof import('@/platform')>()
  return { ...actual, platform: new Proxy(actual.platform, { get: (target, key, receiver) =>
    key === 'kind' ? 'capacitor' : Reflect.get(target, key, receiver) }) }
})
vi.mock('@/store/chatContext', async original => ({ ...await original<object>(), useChatStore: () => ({ createGroupChat: vi.fn() }) }))
vi.mock('@/store/contactsContext', async original => ({ ...await original<object>(), useContactsStore: () => ({ contacts: [], sentRequests: [] }) }))
vi.mock('@/store/auth', async original => ({ ...await original<object>(), useAuth: () => ({ user: null }) }))
vi.mock('@/lib/replica', async original => ({ ...await original<object>(), useReplica: () => ({ state: 'idle' }), useReplicaFetching: () => false }))

let root: Root | undefined
afterEach(() => {
  native.on = false
  root?.unmount()
  root = undefined
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function mount(node: ReactNode) {
  root ??= createRoot(document.body.appendChild(document.createElement('div')))
  flushSync(() => root!.render(node))
}

const MOTION = { duration: 280, easing: 'linear(0, 0.55, 0.85, 0.97, 1)' }

async function keyboard(inset: number) {
  window.dispatchEvent(Object.assign(new Event('gugu:phone-keyboard'), { inset, ...MOTION }))
  await until('the phone shell ends at the keyboard', () =>
    document.querySelector<HTMLElement>('[data-phone-shell]')?.style.getPropertyValue('--phone-viewport-height') === `${innerHeight - inset}px`)
}

for (const group of [true, false]) {
  it(`${group ? 'New group chat' : 'Add contact'}: lands above a rising keyboard and goes down with a falling one, on its timing`, async () => {
    await page.viewport(375, 720)
    native.on = true
    mount(<PhoneViewportShell mobile data-phone-shell="">
      {group ? <CreateGroupChatSheet open onClose={vi.fn()} onCreated={vi.fn()} /> :
        <Sheet testId="contact" onClose={vi.fn()}><AddFriendContent onClose={vi.fn()} /></Sheet>}
    </PhoneViewportShell>)
    const testId = group ? 'create-group-modal' : 'contact'
    await until(`${testId} is open`, () => document.querySelector(`[data-testid="${testId}"]`) !== null)
    const box = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!
    await waitForEntranceSettled(box)
    const layer = box.parentElement!
    await userEvent.click(box.querySelector('input')!)
    let glide: Animation | undefined
    const animate = Element.prototype.animate
    vi.spyOn(Element.prototype, 'animate').mockImplementation(function (this: Element, frames, options) {
      const animation = animate.call(this, frames, options)
      if (this === layer) { glide = animation; animation.pause(); animation.currentTime = 0 }
      return animation
    })

    // The WebView keeps its height; the keyboard covers its bottom 360 px and the card lands above it at once.
    await keyboard(360)
    expect(innerHeight).toBe(720)
    expect(glide).toBeUndefined()
    const up = box.getBoundingClientRect()
    expect(up.top).toBeGreaterThanOrEqual(0)
    expect(up.bottom).toBeLessThanOrEqual(720 - 360 + 1)

    // Falling: the card starts where it was and goes down on the keyboard's own duration and curve.
    await keyboard(0)
    expect(glide).toBeDefined()
    const timing = glide!.effect!.getTiming()
    expect(timing.duration).toBe(MOTION.duration)
    // The browser writes the easing back in its own form.
    expect(timing.easing).toBe(document.body.animate([], { easing: MOTION.easing }).effect!.getTiming().easing)
    expect(Math.abs(box.getBoundingClientRect().top - up.top)).toBeLessThan(1)
    glide!.finish()
    expect(box.getBoundingClientRect().bottom).toBeGreaterThan(720 - 1)
  })
}

// The chat's dock: a falling keyboard is reported before it moves, and the dock goes down with it instead of landing
// at the bottom while the keyboard still covers it.
it('the chat dock lands above a rising keyboard and goes down with a falling one, on its timing', async () => {
  await page.viewport(375, 720)
  native.on = true
  mount(<PhoneViewportShell mobile data-phone-shell="" style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column' }}>
    <div style={{ position: 'relative', flex: 1, minHeight: 0 }}>
      <ChatBottomDock reserve={false}><textarea aria-label="draft" /></ChatBottomDock>
    </div>
  </PhoneViewportShell>)
  await until('the dock is laid out', () => document.querySelector('[data-chat-bottom-dock]') !== null)
  const dock = document.querySelector<HTMLElement>('[data-chat-bottom-dock]')!
  let glide: Animation | undefined
  const animate = Element.prototype.animate
  vi.spyOn(Element.prototype, 'animate').mockImplementation(function (this: Element, frames, options) {
    const animation = animate.call(this, frames, options)
    if (this === dock) { glide = animation; animation.pause(); animation.currentTime = 0 }
    return animation
  })
  await keyboard(360)
  expect(glide).toBeUndefined()
  const up = dock.getBoundingClientRect()
  expect(up.bottom).toBeLessThanOrEqual(720 - 360 + 1)
  await keyboard(0)
  expect(glide).toBeDefined()
  expect(glide!.effect!.getTiming().duration).toBe(MOTION.duration)
  expect(Math.abs(dock.getBoundingClientRect().bottom - up.bottom)).toBeLessThan(1)
  glide!.finish()
  expect(dock.getBoundingClientRect().bottom).toBeGreaterThan(720 - 1)
})
