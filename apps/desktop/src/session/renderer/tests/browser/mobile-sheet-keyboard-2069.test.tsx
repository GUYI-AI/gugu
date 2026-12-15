import { createRoot, type Root } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { useState, type ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { AddFriendContent } from '@/components/chat/chatList/PlusMenu'
import { CreateGroupChatSheet } from '@/components/CreateGroupChatModal'
import { Sheet } from '@/components/ui/Sheet'
import { PhoneViewportShell } from '@/mobile/PhoneViewportShell'
import { until, waitForEntranceSettled } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n'
import '@/i18n/registerContactsCatalog'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'

// Exercise the native phone shell at both phone and iPad widths. Data and services are not involved.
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
  root?.unmount()
  root = undefined
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function Form({ name, onApply }: { name: string; onApply: () => void }) {
  return <form style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 280, padding: 20, gap: 16 }} onSubmit={event => { event.preventDefault(); onApply() }}>
    <label htmlFor={name}>{name}</label>
    <input id={name} aria-label={name} style={{ minHeight: 44, flexShrink: 0 }} />
    <button type="submit" style={{ marginTop: 'auto', minHeight: 44, flexShrink: 0 }}>Apply {name}</button>
  </form>
}

function mount(node: ReactNode) {
  root ??= createRoot(document.body.appendChild(document.createElement('div')))
  flushSync(() => root!.render(node))
}

async function settled(testId: string) {
  await until(`${testId} is open`, () => document.querySelector(`[data-testid="${testId}"]`) !== null)
  const box = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!
  await waitForEntranceSettled(box)
  return box
}

function reachable(control: HTMLElement, top: number, bottom: number) {
  const rect = control.getBoundingClientRect()
  expect(rect.top).toBeGreaterThanOrEqual(top - 1)
  expect(rect.bottom).toBeLessThanOrEqual(bottom + 1)
  expect(control.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))).toBe(true)
}

// A browser either shrinks only the visual viewport under the keyboard ('visual') or resizes the page itself ('resize').
function keyboardViewport(height: number) {
  const viewport = window.visualViewport!
  const visibleHeight = vi.spyOn(viewport, 'height', 'get').mockReturnValue(height)
  const offsetTop = vi.spyOn(viewport, 'offsetTop', 'get').mockReturnValue(0)
  const show = async (mode: 'visual' | 'resize') => {
    visibleHeight.mockReturnValue(360)
    offsetTop.mockReturnValue(mode === 'visual' ? 24 : 0)
    if (mode === 'resize') await page.viewport(window.innerWidth, 360)
    window.dispatchEvent(Object.assign(new Event('gugu:phone-keyboard'), { visible: true }))
    window.dispatchEvent(new Event('resize'))
    await until('the phone shell follows the visible viewport', () =>
      document.querySelector<HTMLElement>('[data-phone-shell]')?.style.getPropertyValue('--phone-viewport-height') === '360px')
    return mode === 'visual' ? 24 : 0
  }
  const hide = async (mode: 'visual' | 'resize') => {
    visibleHeight.mockReturnValue(height)
    offsetTop.mockReturnValue(0)
    if (mode === 'resize') await page.viewport(window.innerWidth, height)
    window.dispatchEvent(Object.assign(new Event('gugu:phone-keyboard'), { visible: false }))
    window.dispatchEvent(new Event('resize'))
    await until('the keyboard viewport is restored', () =>
      document.querySelector<HTMLElement>('[data-phone-shell]')?.style.getPropertyValue('--phone-viewport-height') === `${height}px`)
  }
  return { show, hide }
}

for (const width of [390, 1180]) {
  for (const mode of ['visual', 'resize'] as const) {
    for (const fit of [false, true]) {
      it(`${width}px ${mode}: ${fit ? 'fit-content' : '85dvh'} form preserves resting geometry and keeps input and action reachable`, async () => {
        await page.viewport(width, 820)
        const keyboard = keyboardViewport(820)
        const apply = vi.fn()
        const content = <Sheet onClose={() => {}} mobileFitContent={fit} testId="form-sheet"><Form name="Connection" onApply={apply} /></Sheet>
        // Without the provider Sheet uses its unchanged, pre-fix CSS geometry.
        mount(content)
        const before = (await settled('form-sheet')).getBoundingClientRect()
        mount(<PhoneViewportShell mobile data-phone-shell="">{content}</PhoneViewportShell>)
        const box = await settled('form-sheet')
        const resting = box.getBoundingClientRect()
        for (const key of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(resting[key] - before[key])).toBeLessThanOrEqual(1)
        if (!fit) expect(Math.abs(resting.height - 820 * 0.85)).toBeLessThanOrEqual(1)

        const input = box.querySelector('input')!
        await userEvent.click(input)
        const top = await keyboard.show(mode)
        await until('the sheet is above the keyboard', () => Math.abs(box.getBoundingClientRect().bottom - (top + 360)) < 1)
        if (!fit) {
          const expectedHeight = mode === 'resize' ? 360 * 0.85 : 360
          expect(Math.abs(box.getBoundingClientRect().height - expectedHeight)).toBeLessThanOrEqual(1)
        }
        const action = box.querySelector<HTMLButtonElement>('button[type=submit]')!
        reachable(input, top, top + 360)
        reachable(action, top, top + 360)
        await userEvent.click(action)
        expect(apply).toHaveBeenCalledOnce()
        await keyboard.hide(mode)
        // The sheet glides back over the phone motion (@@@keyboard-follow, #4716): its resting box is where that lands.
        await waitForEntranceSettled(box.parentElement!, { subtree: true })
        const restored = box.getBoundingClientRect()
        for (const key of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(restored[key] - before[key])).toBeLessThanOrEqual(1)
      })
    }

    it(`${width}px ${mode}: nested sheets use the visible height once and only the child closes`, async () => {
      await page.viewport(width, 820)
      const keyboard = keyboardViewport(820)
      const apply = vi.fn()
      function NestedForms() {
        const [child, setChild] = useState(false)
        return <Sheet onClose={() => {}} testId="parent-sheet">
          <Form name="Parent" onApply={() => setChild(true)} />
          {child && <Sheet onClose={() => setChild(false)} mobileFitContent testId="child-sheet"><Form name="Child" onApply={apply} /></Sheet>}
        </Sheet>
      }
      mount(<PhoneViewportShell mobile data-phone-shell=""><NestedForms /></PhoneViewportShell>)
      const parent = await settled('parent-sheet')
      await userEvent.click(parent.querySelector<HTMLButtonElement>('button[type=submit]')!)
      const child = await settled('child-sheet')
      await userEvent.click(child.querySelector('input')!)
      const top = await keyboard.show(mode)
      await until('both sheet layers follow the keyboard', () => [parent, child].every(box => Math.abs(box.getBoundingClientRect().bottom - (top + 360)) < 1))
      reachable(child.querySelector('input')!, top, top + 360)
      const action = child.querySelector<HTMLButtonElement>('button[type=submit]')!
      reachable(action, top, top + 360)
      await userEvent.click(action)
      expect(apply).toHaveBeenCalledOnce()
      await userEvent.keyboard('{Escape}')
      await until('Escape closes only the child', () => !document.querySelector('[data-testid=child-sheet]'))
      expect(document.querySelector('[data-testid=parent-sheet]')).not.toBeNull()
    })
  }
}

// Stable geometry cannot detect the modal scrim flashing BELOW the moving sheet.
async function bottomPixel(x?: number) {
  const image = new Image()
  image.src = `data:image/png;base64,${await page.screenshot({ save: false, base64: true })}`
  await image.decode()
  const context = document.createElement('canvas').getContext('2d')!
  context.drawImage(image, x ?? Math.floor(image.width / 2), image.height - 3, 1, 1, 0, 0, 1, 1)
  return [...context.getImageData(0, 0, 1, 1).data]
}

for (const fit of [false, true]) {
  it(`resize: ${fit ? 'fit-content' : '85dvh'} keeps the card surface under the moving edge when the keyboard hides`, async () => {
    await page.viewport(375, 720)
    const keyboard = keyboardViewport(720)
    mount(<PhoneViewportShell mobile data-phone-shell="">
      <Sheet testId="moving-sheet" mobileFitContent={fit} onClose={() => {}}>
        <Form name="Search" onApply={() => {}} />
      </Sheet>
    </PhoneViewportShell>)
    const box = await settled('moving-sheet')
    const ink = await bottomPixel()
    await userEvent.click(box.querySelector('input')!)
    await keyboard.show('resize')
    await waitForEntranceSettled(box.parentElement!, { subtree: true })
    const start = box.getBoundingClientRect().top
    // Freeze the real first paint before yielding to the runner, even if the browser is busy.
    const animate = Element.prototype.animate
    vi.spyOn(Element.prototype, 'animate').mockImplementation(function (this: Element, frames, options) {
      const animation = animate.call(this, frames, options)
      if (this === box || this === box.parentElement) { animation.pause(); animation.currentTime = 0 }
      return animation
    })
    await keyboard.hide('resize')
    expect(Math.abs(box.getBoundingClientRect().top - start)).toBeLessThan(1)
    expect(await bottomPixel()).toEqual(ink)
  })
}

for (const group of [true, false]) {
  it(`resize: ${group ? 'New group chat' : 'Add contact'} paints the whole visible card on every keyboard frame`, async ({ onTestFinished }) => {
    const rootElement = document.documentElement
    const theme = rootElement.dataset.theme
    rootElement.dataset.theme = 'light'
    onTestFinished(() => { if (theme === undefined) delete rootElement.dataset.theme; else rootElement.dataset.theme = theme })
    await page.viewport(375, 720)
    const keyboard = keyboardViewport(720)
    mount(<PhoneViewportShell mobile data-phone-shell="">
      {group ? <CreateGroupChatSheet open onClose={vi.fn()} onCreated={vi.fn()} /> :
        <Sheet testId="contact" onClose={vi.fn()}><AddFriendContent onClose={vi.fn()} /></Sheet>}
    </PhoneViewportShell>)
    const box = await settled(group ? 'create-group-modal' : 'contact')
    const layer = box.parentElement!
    const input = box.querySelector('input')!
    await userEvent.click(input)
    let motion: Animation | undefined
    const animate = Element.prototype.animate
    vi.spyOn(Element.prototype, 'animate').mockImplementation(function (this: Element, frames, options) {
      const animation = animate.call(this, frames, options)
      if (this === box || this === layer) {
        motion = animation
        motion.pause()
        motion.currentTime = 0
      }
      return animation
    })
    for (const direction of ['show', 'hide'] as const) {
      motion = undefined
      await keyboard[direction]('resize')
      // The WebView already ends at the rising keyboard: the card's first frame lies wholly inside it, never below.
      if (direction === 'show') {
        const first = box.getBoundingClientRect()
        expect(first.top).toBeGreaterThanOrEqual(0)
        expect(first.bottom).toBeLessThanOrEqual(innerHeight + 1)
      }
      // Set inside the animate spy, which TypeScript cannot see from this loop.
      const glide = motion as Animation | undefined
      if (!glide) {
        reachable(input, 0, innerHeight)
        continue
      }
      await glide.ready
      const duration = Number(glide.effect!.getTiming().duration)
      for (let i = 0; i <= 12; i++) {
        glide.currentTime = duration * i / 12
        // Once the top corners are in view the card must extend all the way to the IME.
        if (box.getBoundingClientRect().top > innerHeight - 40) continue
        // Sample the left gutter: card or footer in light mode, never the grey modal scrim.
        expect((await bottomPixel(10))[0]).toBeGreaterThan(210)
      }
      glide.finish()
      await waitForEntranceSettled(layer, { subtree: true })
      reachable(input, 0, innerHeight)
    }
  })
}
