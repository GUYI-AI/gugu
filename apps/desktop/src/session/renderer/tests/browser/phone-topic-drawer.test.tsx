import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { cdp, page, userEvent } from 'vitest/browser'
import { Capacitor } from '@capacitor/core'
import '@/i18n/registerMainCatalog'
import { i18n, LocalizationProvider, setLocalePreference } from '@/i18n'
import { focusComposer, registerComposerFocusTarget } from '@/lib/focusComposer'
import { installOwnedAgentEntry } from '@/lib/ownedAgentConversation'
import { pressBack } from '@/components/ui/sheetStack'
import { PhoneChatLayers } from '@/mobile/chat/PhoneChatLayers'
import { PhoneChatPage, type PhoneChatPageHandle } from '@/mobile/PhoneChatPage'
import { openInfoTab } from '@renderer/features/chats/chat-tabs/chat-layouts'
import { PhoneViewportShell } from '@/mobile/PhoneViewportShell'
import { ThemeProvider } from '@/store/theme'
import { chat, createReactHarness, displayIdentity, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { chatWindowStub } from '../../../../../../../tests/support/chatWindowStub'
import { captureOpenedChats } from '../../../../../../../tests/support/openedChats'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '../../../../../../../tests/support/forget-workspace'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import '@/i18n/registerMessagingCatalog'

// owner 12-19: a topic is a drawer over the conversation it came from, which stays where it was being read.

vi.mock('@/lib/chat', async original => ({
  ...await original<object>(), ...await import('../../../../../../../tests/support/contactsChatServiceTestDouble'),
  readAuthorizedMessageById: async () => null,
}))
vi.mock('@/lib/topics', async original => ({ ...await original<object>(), topicService: { listTopicsOfChat: vi.fn(async () => []) } }))
vi.mock('@/hooks/useRoomCollab', async original => ({ ...await original<object>(), useRoomCollab: () => ({ snapshot: null, error: null, reload: vi.fn(), authorityRevision: 0 }) }))

const STATUS_BAR = 38, GESTURE_BAR = 24, PEEK = 10
let harness: ReturnType<typeof createReactHarness>
let opened: ReturnType<typeof captureOpenedChats>
const statusBar = (top: number, bottom = 0) => cdp().send('Emulation.setSafeAreaInsetsOverride', { insets: { top, bottom, left: 0, right: 0 } })
beforeEach(async () => { await statusBar(STATUS_BAR); harness = createReactHarness(); opened = captureOpenedChats() })
afterEach(async () => {
  opened.stop()
  harness.cleanup()
  document.documentElement.removeAttribute('data-phone-root')
  await statusBar(0)
})

const frames = (n: number) => new Promise<void>((resolve) => { const step = (k: number) => k <= 0 ? setTimeout(resolve) : requestAnimationFrame(() => step(k - 1)); step(n) })
const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)
const drawer = () => find('[data-testid="phone-topic-drawer"]')
const panel = (id: string) => find(`[data-chat-surface="${id}"]`)
const behind = () => find('.gg-phone-topic-behind')!
const list = (id: string) => [...panel(id)!.querySelectorAll<HTMLElement>('[data-message-list-flow]')][0].parentElement!
/** The drawer's own moves from here on, whatever the machine's pace: one is told of before it is drawn. */
const moves = () => {
  const seen: string[] = []
  const note = (event: TransitionEvent) => { if (event.target === drawer()) seen.push(event.propertyName) }
  document.addEventListener('transitionrun', note)
  onTestFinished(() => document.removeEventListener('transitionrun', note))
  return seen
}
/** Nothing is on its way any more. What is held in the conversation under the drawer (holdAnimations: a rate of 0) does not end. */
const still = async () => {
  do await frames(2); while (document.getAnimations().some(move => move instanceof CSSTransition && move.playState === 'running' && move.playbackRate !== 0))
  await frames(2)
}

/** The phone's chat page with a group, a private chat, and a topic of each; `draw` is what the shell does when another chat opens. */
async function mountPhone(active: string, { listed = true, enabled = true, rows = 60, words = (id: string, n: number) => `${id} 第 ${n + 1} 条` } = {}) {
  await page.viewport(347, 754)
  setLocalePreference('zh-CN')
  await i18n.changeLanguage('zh-CN')
  document.documentElement.setAttribute('data-phone-root', '')
  const topic = (id: string, name: string, source: string) => chat({ id, kind: 'topic', name, source_chat_id: source })
  const chats = [
    ...(listed ? [chat({ id: 'group', kind: 'group', name: '供应链协同组' })] : []),
    chat({ id: 'dm', kind: 'dm', name: '', peer_user_id: 'lin' }),
    topic('t1', '冷链排期核对', 'group'), topic('t2', '杭州干线晚班', 'group'), topic('t3', '回访提纲', 'dm'),
  ]
  const state = chatWindowStub()
  for (const { id } of chats) state.write(id, () => Array.from({ length: rows }, (_, n) => message({ id: `${id}-${n}`, chat_id: id, seq: n + 1,
    sender_user_id: n % 2 ? 'me' : 'lin', is_mine: n % 2 === 1, created_at: new Date(Date.UTC(2026, 11, 18, 8, n)).toISOString(), content: words(id, n) })))
  const settled = new Map<string, unknown>()
  const conversations = { ...state.conversations, read: (id: string, viewer: never) => {
    if (!settled.has(id)) settled.set(id, { ...state.conversations.read(id, viewer), loading: false, openSettled: true })
    return settled.get(id)
  } }
  const onBack = vi.fn(), leave = vi.fn(), chatPage = createRef<PhoneChatPageHandle>()
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column;background:var(--bg);color:var(--fg)'
  const draw = async (id: string, onScreen = true) => {
    await renderWithAppProviders(harness, <ThemeProvider><LocalizationProvider>
      <PhoneViewportShell mobile data-phone-shell="" data-ta-scope="" data-gugu-shell-phase="active"
        style={{ display: 'flex', width: '100vw', flexDirection: 'column', position: 'fixed', left: 0, overflow: 'hidden', background: 'var(--ta-panel-bg)', paddingTop: 'env(safe-area-inset-top)' }}>
        <div style={{ flex: 1, minHeight: 0, display: 'flex', position: 'relative', overflow: 'hidden' }}>
          <div data-mobile-tab-pager="" />
          <PhoneChatPage ref={chatPage} mobile shown enabled={enabled} desktopShown={false} place={id} onBack={leave}>
            <div className="flex min-h-0 min-w-0 flex-[1_1_auto]"><PhoneChatLayers imPage chatId={id} onScreen={onScreen} onBack={onBack} /></div>
          </PhoneChatPage>
        </div>
      </PhoneViewportShell>
    </LocalizationProvider></ThemeProvider>, {
      auth: { id: 'me', avatarUrl: '' },
      chat: { conversations: conversations as never, activeChat: chats.find(row => row.id === id), activeChatId: id, chats,
        identitiesById: { me: displayIdentity('me', { display_name: '我' }), lin: displayIdentity('lin', { display_name: '林澈' }) } },
    })
    await until(`${id} laid out`, () => !!panel(id)?.querySelector('[data-msg-id]'))
  }
  await draw(active)
  return { draw, onBack, leave, back: () => chatPage.current!.back() }
}

async function pull(by: number[], { pauseMs = 0 } = {}) {
  const head = find('[data-phone-topic-header]')!, box = head.getBoundingClientRect()
  // The release speed is read off the events' own times: `pauseMs` apart, however late a busy machine delivers them.
  let at = performance.now()
  const say = (type: string, dy: number) => {
    const event = new PointerEvent(type, { pointerId: 5, clientX: box.left + 60, clientY: box.top + 8 + dy, bubbles: true })
    Object.defineProperty(event, 'timeStamp', { value: at })
    head.dispatchEvent(event)
    at += pauseMs
  }
  say('pointerdown', 0)
  for (const dy of by) { if (pauseMs) await new Promise(resolve => setTimeout(resolve, pauseMs)); say('pointermove', dy) }
  return Object.assign(() => say('pointerup', by.at(-1)!), { on: (dy: number) => say('pointermove', dy) })
}

it('rises over the group, which stays mounted where it was read, and goes down to it again', async () => {
  const { draw } = await mountPhone('group')
  const group = panel('group')!
  await until('opened at its end', () => list('group').scrollTop > 400)
  await frames(20)
  list('group').scrollTop = 400
  // The rows above get their real height as they come near: the row being read keeps its place, the number does not.
  await frames(10)
  const at = () => find('[data-msg-id="group-30"]')!.getBoundingClientRect().top
  const [place, row] = [list('group').scrollTop, at()]
  expect(list('group').scrollHeight - list('group').clientHeight - place).toBeGreaterThan(200)

  const moved = moves()
  // It goes out of reach once the drawer is at rest, and without `inert`, for which the browser styles the whole group again.
  const reach: [string | null, number][] = []
  const watch = new MutationObserver((changes) => { for (const { attributeName } of changes) reach.push([attributeName, drawer()!.getAnimations().length]) })
  watch.observe(behind(), { attributes: true, attributeFilter: ['inert', 'aria-hidden'] })
  await draw('t1')
  await still()
  watch.disconnect()
  expect(moved).toEqual(['translate'])
  expect(reach).toEqual([['aria-hidden', 0]])
  const box = drawer()!.getBoundingClientRect()
  expect([box.left, box.top, box.width, box.bottom]).toEqual([0, STATUS_BAR + PEEK, 347, 754])
  // At rest nothing on it makes it the frame of what it has fixed to the screen, and it keeps the layer it moved on.
  expect([getComputedStyle(drawer()!).translate, getComputedStyle(drawer()!).transform, getComputedStyle(drawer()!).willChange]).toEqual(['none', 'none', 'opacity'])
  expect(behind().contains(group)).toBe(true)
  expect(behind().ariaHidden).toBe('true')
  const back = behind().getBoundingClientRect()
  expect([back.top, Math.round(back.width)]).toEqual([STATUS_BAR, Math.round(347 * 0.925)])
  expect(find('[data-phone-shell]')!.hasAttribute('data-phone-topic-stage')).toBe(true)

  await draw('group')
  expect(drawer()!.inert).toBe(true)
  await until('the drawer is gone', () => !drawer())
  expect(panel('group')).toBe(group)
  expect(behind().ariaHidden).toBeNull()
  expect(behind().getBoundingClientRect().width).toBe(347)
  expect([list('group').scrollTop, at()]).toEqual([place, row])
  expect(find('[data-phone-shell]')!.hasAttribute('data-phone-topic-stage')).toBe(false)
})

it.each(['code', 'a Tab'])('keeps the focus out of the group behind, where %s would put it, until the topic closes', async (how) => {
  const { draw } = await mountPhone('group')
  const editor = () => panel('group')!.querySelector<HTMLElement>('[contenteditable]')!
  editor().focus()
  await draw('t1')
  await still()
  expect(behind().contains(document.activeElement)).toBe(false)
  const last = how === 'code' ? drawer()!.querySelector<HTMLElement>('[contenteditable]')! : find('[data-testid="phone-topic-gap"]')!
  last.focus()
  expect(behind().inert, 'nothing has tried yet').toBe(false)
  if (how === 'code') editor().focus()
  else await userEvent.keyboard('{Shift>}{Tab}{/Shift}') // from the first key after the group
  expect(document.activeElement, 'it goes back to where it was').toBe(last)
  expect(behind().inert).toBe(true)
  await draw('group')
  await until('the drawer is gone', () => !drawer())
  expect([behind().inert, behind().ariaHidden]).toEqual([false, null])
  editor().focus()
  expect(document.activeElement).toBe(editor())
})

it('stops what loops in the group behind while it is covered, and nothing of the drawer\'s own moves', async () => {
  const { draw } = await mountPhone('group')
  const loop = document.createElement('i')
  loop.style.cssText = 'display:block;width:8px;height:8px;animation:gg-test-loop 1s linear infinite'
  const rule = document.head.appendChild(document.createElement('style'))
  rule.textContent = '@keyframes gg-test-loop { to { opacity: .5 } }'
  onTestFinished(() => rule.remove())
  panel('group')!.append(loop)
  const rate = () => loop.getAnimations()[0].playbackRate
  expect(rate()).toBe(1)
  await draw('t1')
  await still()
  expect(rate()).toBe(0)
  // Pulled and let go, the page behind moves back with the drawer.
  const width = behind().getBoundingClientRect().width, lift = await pull([30, 60, 80], { pauseMs: 60 })
  expect(behind().getBoundingClientRect().width).toBeGreaterThan(width)
  await new Promise(resolve => setTimeout(resolve, 200))
  lift()
  await frames(2)
  expect(behind().getAnimations().map(move => move.playbackRate)).toEqual([1])
  await until('settled', () => behind().getBoundingClientRect().width === width)
  await draw('group')
  await until('the drawer is gone', () => !drawer())
  expect(rate()).toBe(1)
})

it('fits the bubbles of a group first drawn under its topic as it does those of a group alone', async () => {
  const said = '预冷要在下午六点前完成，车到之后先测车厢温度，再按批次装车。Keep the door shut while the driver signs. '
  const { draw } = await mountPhone('t1', { words: (_, n) => said.slice(n % 9, 9 + n % 9 + (n * 17) % (said.length - 18)) })
  await until('the group under it', () => !!panel('group'))
  const bubbles = () => [...panel('group')!.querySelectorAll<HTMLElement>('[data-phone-chat-bubble]')].filter(one => one.querySelector('.gg-md'))
  const fits = () => bubbles().map(one => ({ id: one.closest<HTMLElement>('[data-msg-id]')!.dataset.msgId, width: one.style.inlineSize, tall: one.offsetHeight }))
  // Read off a page drawn smaller, a width may come out a 64th of a pixel apart.
  const same = (now: ReturnType<typeof fits>, before: ReturnType<typeof fits>) => {
    expect(now.map(({ id, width, tall }) => [id, !!width, tall])).toEqual(before.map(({ id, width, tall }) => [id, !!width, tall]))
    now.forEach(({ width }, n) => { if (width) expect(Math.abs(parseFloat(width) - parseFloat(before[n].width))).toBeLessThan(1 / 32) })
  }
  await still()
  await frames(10)
  expect(behind().getBoundingClientRect().width).toBeLessThan(347)
  const under = fits()
  expect(under.filter(({ width }) => width).length).toBeGreaterThan(4)
  await draw('group')
  await until('the drawer is gone', () => !drawer())
  await frames(5)
  same(fits(), under)
  // Fitted again, as large as it is.
  document.fonts.dispatchEvent(new Event('loadingdone'))
  await frames(5)
  same(fits(), under)
  // And no narrower than its own lines need.
  for (const one of bubbles()) {
    const [width, tall] = [one.style.inlineSize, one.offsetHeight]
    one.style.removeProperty('inline-size')
    expect(one.offsetHeight).toBe(tall)
    if (width) one.style.setProperty('inline-size', width)
  }
})

it('comes up with its messages drawn', async () => {
  const { draw } = await mountPhone('group')
  const missing = new Set<string>()
  let looks = 0
  const look = () => {
    if (drawer()?.getAnimations().length) {
      looks += 1
      for (const row of drawer()!.querySelectorAll<HTMLElement>('[data-msg-id]')) {
        const box = row.getBoundingClientRect()
        if (box.top < 754 && box.bottom > 0 && !row.querySelector('[data-message-bubble-row]')!.checkVisibility({ contentVisibilityAuto: true })) missing.add(row.dataset.msgId!)
      }
    }
    watching = requestAnimationFrame(look)
  }
  let watching = requestAnimationFrame(look)
  onTestFinished(() => cancelAnimationFrame(watching))
  await draw('t1')
  await still()
  expect(looks).toBeGreaterThan(2)
  expect([...missing]).toEqual([])
  // At rest the ones out of sight are left out again.
  const body = drawer()!.querySelector<HTMLElement>('.gg-msg-row[data-laid-out] > [data-row-body]')!
  expect(getComputedStyle(body).contentVisibility).toBe('auto')
})

it('leaves the group as the browser has it: the box beside it stands through a topic', async () => {
  const { draw } = await mountPhone('group')
  // A box that came after the group only with a topic would have everything in the group styled again (it is the last child, then not).
  const beside = behind().nextElementSibling
  expect(beside).not.toBeNull()
  await draw('t1')
  expect(behind().nextElementSibling).toBe(beside)
  await draw('group')
  await until('the drawer is gone', () => !drawer())
  expect(behind().nextElementSibling).toBe(beside)
})

it.each([['before', 'group'], ['after', 't1']])('the group\'s details page, open %s the topic, starts where the group behind does', async (_, first) => {
  const { draw } = await mountPhone(first)
  await until('the group', () => !!panel('group'))
  openInfoTab('group')
  const details = () => behind().querySelector<HTMLElement>('[data-phone-side-page]')
  await until('the group\'s details page', () => !!details())
  const top = () => Math.round(details()!.getBoundingClientRect().top)
  if (first === 'group') expect(top(), 'a page of its own').toBe(STATUS_BAR)
  await draw('t1')
  await still()
  expect(top()).toBe(Math.round(behind().firstElementChild!.getBoundingClientRect().top))
  await draw('group')
  await until('the drawer is gone', () => !drawer())
  expect(top()).toBe(STATUS_BAR)
  // A chat keeps its details page open for the next test too.
  pressBack()
  await until('closed', () => !details())
})

it('names the topic over the conversation it came from, and its ⋯ and ✕ are 44px keys', async () => {
  const { draw } = await mountPhone('t1')
  const head = () => find('[data-phone-topic-header]')!
  expect(head().querySelector('.gg-phone-topic-head-name')?.textContent).toBe('冷链排期核对')
  expect(head().querySelector('[data-phone-header-source]')?.textContent).toBe('供应链协同组')
  const keys = [...head().querySelectorAll<HTMLElement>('.gg-icon-btn')].map(key => key.getBoundingClientRect())
  expect(keys.map(key => [key.width, key.height, key.right])).toEqual([[44, 44, 303], [44, 44, 347]])
  await draw('t3')
  expect(head().querySelector('[data-phone-header-source]')?.textContent).toBe('林澈')
})

it.each([
  ['its ✕', async () => { await page.getByRole('button', { name: '关闭话题' }).click() }],
  ['a press above it', async () => { await page.getByTestId('phone-topic-gap').click({ position: { x: 170, y: 4 } }) }],
  ['a pull on its head', async () => { (await pull([20, 60, 120], { pauseMs: 40 }))() }],
  ['a short flick of its head', async () => { (await pull([10, 24, 46], { pauseMs: 8 }))() }],
])('goes back to the conversation it came from by %s', async (_, close) => {
  const { onBack } = await mountPhone('t1')
  await still()
  await close()
  await until('the group is asked for', () => opened.chatIds.length > 0)
  expect(opened.chatIds).toEqual(['group'])
  expect(onBack).not.toHaveBeenCalled()
})

it('follows the finger, the conversation behind with it, and settles back from a short slow pull', async () => {
  await mountPhone('t1')
  await still()
  const top = drawer()!.getBoundingClientRect().top, width = behind().getBoundingClientRect().width
  const lift = await pull([30, 60, 80], { pauseMs: 60 })
  expect(drawer()!.getBoundingClientRect().top).toBe(top + 80)
  expect(behind().getBoundingClientRect().width).toBeGreaterThan(width)
  expect(behind().getBoundingClientRect().width).toBeLessThan(347)
  await new Promise(resolve => setTimeout(resolve, 200))
  lift()
  await still()
  expect(drawer()!.getBoundingClientRect().top).toBe(top)
  expect(behind().getBoundingClientRect().width).toBe(width)
  expect(opened.chatIds).toEqual([])

  const up = await pull([-50], { pauseMs: 20 })
  expect(Math.round(drawer()!.getBoundingClientRect().top)).toBe(top - 7)
  up()
  await still()
  expect(drawer()!.getBoundingClientRect().top).toBe(top)
})

/** The system's back gesture, as Android tells of it. */
const gesture = (phase: string, progress = 0) => window.dispatchEvent(new CustomEvent('gugu:native-back-progress', { detail: { phase, progress } }))
const chatPageBox = () => find('[data-shell-chat-detail]')!
const atRest = () => ({ top: drawer()!.getBoundingClientRect().top, behind: behind().getBoundingClientRect().width })

// owner 12-20: back goes to the group first, then to the list.
describe('back over an open topic', () => {
  // `enabled` is false with another conversation under this one on the way back (a notification tapped in a chat): the topic still closes first.
  it.each([['over the list', true], ['over another conversation', false]])('%s, takes the drawer alone with it and closes it', async (_, enabled) => {
    const { back, leave, onBack } = await mountPhone('t1', { enabled })
    await still()
    const rest = atRest()
    gesture('started')
    expect(getComputedStyle(drawer()!).willChange, 'a layer of its own before it moves').toBe('transform')
    expect(atRest()).toEqual(rest)
    gesture('progressed', 0.3)
    expect(drawer()!.getBoundingClientRect().top).toBeCloseTo(rest.top + 0.3 * 347, 1)
    expect(behind().getBoundingClientRect().width).toBeGreaterThan(rest.behind)
    expect([chatPageBox().style.transform, chatPageBox().hasAttribute('data-sliding')]).toEqual(['', false])
    expect(back()).toBe(true)
    await until('the group is asked for', () => opened.chatIds.length > 0)
    await still()
    expect(opened.chatIds).toEqual(['group'])
    expect([leave.mock.calls.length, onBack.mock.calls.length, chatPageBox().style.transform]).toEqual([0, 0, ''])
  })

  it('without a gesture closes it too, and the next one leaves the page', async () => {
    const { draw, back, leave } = await mountPhone('t1')
    await still()
    expect(back()).toBe(true)
    await until('the group is asked for', () => opened.chatIds.length > 0)
    expect(opened.chatIds).toEqual(['group'])
    await draw('group')
    await until('the drawer is gone', () => !drawer())
    expect(leave).not.toHaveBeenCalled()
    expect(back()).toBe(true)
    await until('the page is left', () => leave.mock.calls.length > 0)
    expect(opened.chatIds).toEqual(['group'])
  })

  it('given up, it settles back', async () => {
    const { leave } = await mountPhone('t1')
    await still()
    const rest = atRest()
    gesture('started'); gesture('progressed', 0.6); gesture('cancelled')
    await still()
    expect(atRest()).toEqual(rest)
    expect([getComputedStyle(drawer()!).translate, getComputedStyle(drawer()!).willChange]).toEqual(['none', 'opacity'])
    expect([opened.chatIds, leave.mock.calls.length]).toEqual([[], 0])
  })

  it('a finger on its head moves nothing while back has it', async () => {
    await mountPhone('t1')
    await still()
    const rest = atRest()
    gesture('started'); gesture('progressed', 0.2)
    const lift = await pull([40, 200])
    expect(drawer()!.getBoundingClientRect().top).toBeCloseTo(rest.top + 0.2 * 347, 1)
    lift()
    expect(drawer()!.getBoundingClientRect().top).toBeCloseTo(rest.top + 0.2 * 347, 1)
    gesture('cancelled')
    await still()
    expect([atRest(), opened.chatIds]).toEqual([rest, []])
  })

  it('takes it from a finger on its head, which moves nothing more', async () => {
    const { draw, back } = await mountPhone('t1')
    await still()
    const finger = await pull([40, 60])
    expect(drawer()!.style.translate, 'positive control: the finger has it').toBe('0px 60px')
    expect(back()).toBe(true)
    finger.on(80)
    expect(drawer()!.style.translate).toBe('0px 104%')
    await until('the group is asked for', () => opened.chatIds.length > 0)
    await draw('group')
    await until('the drawer is gone', () => !drawer())
    finger.on(120)
    expect([behind().style.scale, find('.gg-phone-topic-behind-shade')!.style.opacity]).toEqual(['', ''])
    finger()
    expect(opened.chatIds).toEqual(['group'])
  })

  it('gone in the middle of it, the next one is a finger\'s again', async () => {
    const { draw } = await mountPhone('t1')
    await still()
    const rest = atRest()
    gesture('started'); gesture('progressed', 0.2)
    await draw('dm')
    await until('the drawer is gone', () => !drawer())
    gesture('cancelled')
    await draw('t1')
    await still()
    const lift = await pull([40, 60], { pauseMs: 60 })
    expect(drawer()!.getBoundingClientRect().top).toBeCloseTo(rest.top + 60, 1)
    lift()
    await still()
    expect([atRest(), opened.chatIds]).toEqual([rest, []])
  })

  it.each([['dm', 'dm', true], ['t2', 't2', true], ['a page over it', 't1', false]] as const)('let go to close just as %s comes, that one stays', async (_, next, onScreen) => {
    const { draw, back } = await mountPhone('t1')
    await still()
    const rest = atRest()
    expect(back()).toBe(true)
    await draw(next, onScreen)
    await frames(4)
    await still()
    expect(opened.chatIds).toEqual([])
    if (next === 'dm') expect(drawer()).toBeNull()
    else expect(atRest()).toEqual(rest)
  })

  it('a page opened in the topic goes first', async () => {
    const { back } = await mountPhone('t1')
    await still()
    const rest = atRest(), details = () => drawer()!.querySelector('[data-phone-side-page]')
    openInfoTab('t1')
    await until('its details page', () => !!details())
    gesture('started'); gesture('progressed', 0.5)
    expect(atRest()).toEqual(rest)
    expect(back(), 'the page has nothing to do with it').toBe(false)
    pressBack()
    await until('its details page closed', () => !details())
    expect([atRest(), opened.chatIds]).toEqual([rest, []])
    expect(back()).toBe(true)
    await until('the group is asked for', () => opened.chatIds.length > 0)
  })

  it('with no conversation in reach behind it, the page goes, the topic on it', async () => {
    const { back, leave } = await mountPhone('t1', { listed: false })
    await still()
    gesture('started'); gesture('progressed', 0.5)
    expect(new DOMMatrix(getComputedStyle(chatPageBox()).transform).e).toBeCloseTo(0.5 * 347, 1)
    expect(drawer()!.style.translate).toBe('')
    expect(back()).toBe(true)
    await until('the page is left', () => leave.mock.calls.length > 0)
    expect(opened.chatIds).toEqual([])
  })

  it('with a private chat with an agent of mine behind it, which is a page of its own, the page goes too', async () => {
    onTestFinished(installOwnedAgentEntry({ open: () => true, owns: id => id === 'lin' }))
    const { back, leave } = await mountPhone('t3')
    await still()
    gesture('started'); gesture('progressed', 0.5)
    expect(new DOMMatrix(getComputedStyle(chatPageBox()).transform).e).toBeCloseTo(0.5 * 347, 1)
    expect(back()).toBe(true)
    await until('the page is left', () => leave.mock.calls.length > 0)
    expect(opened.chatIds).toEqual([])
  })

  it('from the left edge on an iPhone does the same, whatever the finger does on its way', async () => {
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('ios')
    const { leave } = await mountPhone('t1')
    await still()
    const rest = atRest(), head = find('[data-phone-topic-header]')!
    let at = 0
    const touch = (type: 'touchstart' | 'touchmove' | 'touchend', x: number, y: number) => {
      const point = new Touch({ identifier: 1, target: head, clientX: x, clientY: y })
      const pointer = { touchstart: 'pointerdown', touchmove: 'pointermove', touchend: 'pointerup' }[type]
      head.dispatchEvent(new PointerEvent(pointer, { pointerId: 7, clientX: x, clientY: y, bubbles: true }))
      const event = new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [point], changedTouches: [point] })
      Object.defineProperty(event, 'timeStamp', { value: at += 200 })
      head.dispatchEvent(event)
    }
    touch('touchstart', 12, 70); touch('touchmove', 52, 74); touch('touchmove', 72, 110)
    expect(drawer()!.getBoundingClientRect().top).toBeCloseTo(rest.top + 60, 1)
    const finger = (identifier: number, x: number) => new Touch({ identifier, target: head, clientX: x, clientY: 110 })
    head.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [finger(1, 72)], changedTouches: [finger(2, 200)] }))
    expect(drawer()!.getBoundingClientRect().top, 'another finger lifted').toBeCloseTo(rest.top + 60, 1)
    touch('touchend', 72, 110)
    await still()
    expect([atRest(), opened.chatIds], 'a short one').toEqual([rest, []])
    touch('touchstart', 12, 70); touch('touchmove', 152, 80); touch('touchmove', 262, 90); touch('touchend', 262, 90)
    await until('the group is asked for', () => opened.chatIds.length > 0)
    expect([opened.chatIds, leave.mock.calls.length, chatPageBox().style.transform]).toEqual([['group'], 0, ''])
  })
})

it('opened from the list it is simply there, and its conversation is under it', async () => {
  await mountPhone('t1')
  expect(drawer()!.getBoundingClientRect().top).toBe(STATUS_BAR + PEEK)
  await until('the group under it', () => !!panel('group'))
  expect(behind().contains(panel('group'))).toBe(true)
  await until('both composers', () => document.querySelectorAll('[data-testid="chat-composer"]').length === 2)
  await until('the group out of reach', () => behind().hasAttribute('data-covered-page'))
  // However late the group's own composer is there, the one in reach is the topic's.
  onTestFinished(registerComposerFocusTarget(() => panel('group')!.querySelector<HTMLElement>('[data-testid="chat-composer"]')))
  expect(focusComposer('quote-attached')).toBe(true)
  expect(drawer()!.contains(document.activeElement)).toBe(true)
})

// The keyboard is the topic's. A list made shorter and tall again lands on its end when it was read near it.
describe.each([['in the middle', 1400], ['a little above its end', 150], ['almost at its end', 40], ['at its end', 0]])('a group read %s', (_, fromEnd) => {
  it.each(['goes down, then the topic is closed', 'is still up when the topic is closed'])('shows the same message first after typing in a topic, when the keyboard %s', async how => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true)
    // Where the keyboard covers the gesture bar, a composer leaves no room for it.
    await statusBar(STATUS_BAR, GESTURE_BAR)
    const keyboard = async (inset: number) => {
      window.dispatchEvent(Object.assign(new Event('gugu:phone-keyboard'), { visible: inset > 0, inset, duration: 285, easing: 'linear', phase: 'target' }))
      await until('the page ends at the keyboard', () => Math.round(find('[data-phone-shell]')!.getBoundingClientRect().bottom) === 754 - inset)
      await still()
    }
    const { draw } = await mountPhone('group')
    await until('opened at its end', () => list('group').scrollTop > 400)
    await frames(20)
    list('group').scrollTop = list('group').scrollHeight - list('group').clientHeight - fromEnd
    await frames(20)
    const first = () => {
      const top = list('group').getBoundingClientRect().top
      const row = [...panel('group')!.querySelectorAll<HTMLElement>('[data-msg-id]')].find(one => one.getBoundingClientRect().bottom > top + 1)!
      return { message: row.dataset.msgId, at: Math.round(row.getBoundingClientRect().top - top) }
    }
    const before = first(), tall = list('group').clientHeight
    await draw('t1')
    await still()
    const editor = drawer()!.querySelector<HTMLElement>('[contenteditable]')!
    editor.focus()
    await keyboard(336)
    expect(list('group').clientHeight, 'the group behind stays as it is').toBe(tall)
    await userEvent.keyboard('hello there')
    await until('typed', () => editor.textContent === 'hello there')
    if (how.startsWith('goes down')) await keyboard(0)
    await draw('group')
    // Nothing is typed into any more: the phone takes its keyboard down as the drawer goes.
    if (!how.startsWith('goes down')) await keyboard(0)
    await until('the drawer is gone', () => !drawer())
    await frames(20)
    expect(first()).toEqual(before)
  })
})

it('goes from one topic of a group to another without moving', async () => {
  const { draw } = await mountPhone('group')
  await draw('t1')
  await still()
  const group = panel('group'), moved = moves()
  await draw('t2')
  await still()
  expect(moved).toEqual([])
  expect(drawer()!.getBoundingClientRect().top).toBe(STATUS_BAR + PEEK)
  expect(panel('t1')).toBeNull()
  expect(panel('group')).toBe(group)
})

it.each([['a private chat', 'dm', 't1'], ['a topic opened from the list', 't3', 'group'], ['a topic opened from the list', 't3', 't1']])('is another page after %s: nothing moves from %s to %s', async (_, from, to) => {
  const { draw } = await mountPhone(from)
  await still()
  const moved: string[] = []
  const note = (event: TransitionEvent) => { if ((event.target as Element).closest('.gg-phone-chat-stack > *, [data-phone-shell]')?.matches('[class*="gg-phone-topic"]')) moved.push(`${(event.target as Element).className} ${event.propertyName}`) }
  document.addEventListener('transitionrun', note)
  onTestFinished(() => document.removeEventListener('transitionrun', note))
  await draw(to)
  await still()
  expect(moved).toEqual([])
})

it('without its conversation in reach, closing it leaves the page as before', async () => {
  const { onBack } = await mountPhone('t1', { listed: false })
  expect(panel('group')).toBeNull()
  expect(find('[data-phone-header-source]')).toBeNull()
  await page.getByRole('button', { name: '关闭话题' }).click()
  expect(onBack).toHaveBeenCalledOnce()
  expect(opened.chatIds).toEqual([])
})

it('leaves the status bar to a page that stands over it', async () => {
  const { draw } = await mountPhone('t1')
  const shell = find('[data-phone-shell]')!, stage = () => getComputedStyle(shell, '::before')
  await still()
  expect([shell.hasAttribute('data-phone-topic-stage'), stage().opacity, stage().height]).toEqual([true, '1', `${STATUS_BAR}px`])
  await draw('t1', false)
  await still()
  expect([shell.hasAttribute('data-phone-topic-stage'), stage().opacity]).toEqual([false, '0'])
})
