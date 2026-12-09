// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clickElement, createNode, createReactHarness, waitForCondition } from '../../../support/testHarness'

const io = vi.hoisted(() => ({
  state: { buildEnded: false, insideSeen: false } as { buildEnded: boolean; insideSeen: boolean } | null,
  // As saveGroupTourState: the account copy changes before the save resolves.
  save: vi.fn(async (_userId: string, change: object): Promise<void> => { if (io.state) io.state = { ...io.state, ...change } }),
  notify: vi.fn(),
  dismiss: vi.fn(),
  follow: vi.fn(),
  sampleWaiting: false as boolean | null,
}))
vi.mock('../../../../apps/desktop/src/lib/groupTour', async (original) => ({
  ...await original<Record<string, unknown>>(),
  useGroupTourState: () => (io.state ? { state: 'value', value: io.state } : { state: 'unknown' }),
  saveGroupTourState: io.save,
}))
vi.mock('../../../../apps/desktop/src/lib/sampleProject', () => ({ useSampleProjectWaiting: () => io.sampleWaiting }))
vi.mock('../../../../apps/desktop/src/lib/notices', () => ({ notify: io.notify, dismissNotice: io.dismiss }))
vi.mock('../../../../apps/desktop/src/lib/guguLinks', () => ({ followLink: io.follow }))
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ identityDb: {} }))
// The primitive owns floating geometry; this suite measures the workflow, not jsdom's zero-sized layout.
vi.mock('../../../../apps/desktop/src/components/ui/Popover', () => ({
  Popover: { Arrow: () => null, Root: ({ children }: { children: unknown }) => children, Portal: ({ children }: { children: unknown }) => children,
    Positioner: ({ children, side, align }: { children: unknown; side: string; align: string }) => createNode('div', { 'data-side': side, 'data-align': align }, children as never),
    Popup: ({ children, ...props }: { children: unknown; 'data-testid'?: string; role?: string; ref?: import('react').Ref<HTMLElement> }) => createNode('section', { ref: props.ref, tabIndex: -1, 'data-testid': props['data-testid'], role: props.role }, children as never) },
}))
const { GroupTour } = await import('../../../../apps/desktop/src/components/productTour/GroupTour')
const { publishSidebarChatSignals, publishSidebarChatView } = await import('../../../../apps/desktop/src/lib/sidebarChatsBridge')
const { i18n } = await import('../../../../apps/desktop/src/i18n/runtime')

const box = (x: number, y: number, width: number, height: number) => () => ({ width, height, x, y, top: y, left: x, right: x + width, bottom: y + height, toJSON() {} }) as DOMRect
const place = <T extends HTMLElement>(element: T, rect: () => DOMRect, attrs: Record<string, string> = {}) => {
  element.getBoundingClientRect = rect
  element.scrollIntoView = vi.fn()
  for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, value)
  return element
}
const el = (tag: string, rect: () => DOMRect, attrs: Record<string, string> = {}) => place(document.createElement(tag), rect, attrs)

let sidebar: HTMLElement
let plus: HTMLElement
beforeEach(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  await i18n.changeLanguage('zh-CN')
  io.state = { buildEnded: false, insideSeen: false }
  io.sampleWaiting = false
  sidebar = el('div', box(60, 0, 260, 700), { 'data-region': 'left-sidebar' })
  plus = el('button', box(280, 52, 32, 32), { 'data-testid': 'sidebar-create-menu' })
  sidebar.append(plus)
  document.body.append(sidebar)
  publishSidebarChatSignals({ listedGroups: new Set(['other']), latestGroup: 'other' })
  publishSidebarChatView({ focusedChatId: null, groups: [] })
})
afterEach(() => {
  document.body.replaceChildren()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

const frames = async (count = 3) => { for (let at = 0; at < count; at++) await act(async () => { await new Promise<void>((resolve) => requestAnimationFrame(() => resolve())) }) }
const card = () => document.querySelector<HTMLElement>('[data-testid^="group-tour-"][role="dialog"]')
async function mount() {
  const harness = createReactHarness()
  await harness.render(createNode(GroupTour, { userId: 'owner-1', request: null }))
  await frames()
  return harness
}
/** The 新建群聊 sheet as CreateGroupChatSheet draws it: the name page, then the picker page with just 创建群聊. */
function openSheet(page: 'name' | 'members') {
  document.querySelector('[data-testid="create-group-modal"]')?.remove()
  const sheet = el('div', box(400, 200, 476, 300), { 'data-testid': 'create-group-modal' })
  if (page === 'name') {
    sheet.append(el('input', box(440, 260, 380, 40), { 'data-testid': 'create-group-name' }))
    sheet.append(el('button', box(768, 450, 92, 32), { 'data-testid': 'create-group-next' }))
  } else sheet.append(el('button', box(768, 450, 92, 32), { 'data-picker-confirm': '' }))
  document.body.append(sheet)
}

describe('group onboarding: build the first group (3 steps), then inside it (4 steps)', () => {
  it('starts on the 「+」 with only 结束引导, recorded as seen the moment it shows, and follows the real UI through the three steps', async () => {
    const h = await mount()
    try {
      await waitForCondition(() => !!card(), 'build card shown')
      expect(card()!.dataset.testid).toBe('group-tour-build-step-menu')
      expect(card()!.textContent).toContain('1 / 3')
      expect(card()!.textContent).toContain('先建一个群')
      const buttons = [...card()!.querySelectorAll('button')].map((button) => button.textContent)
      expect(buttons).toEqual(['结束引导'])
      // Shown = seen: recorded at once, and the steps stay on screen (dev mgmt 12-06: it auto-shows once per account).
      expect(io.save).toHaveBeenCalledExactlyOnceWith('owner-1', { buildEnded: true })

      // The menu open: the step points at 新建群聊 in it.
      const item = el('div', box(200, 90, 160, 32), { 'data-testid': 'sidebar-create-create-group' })
      document.body.append(item)
      await frames()
      expect(card()!.dataset.testid).toBe('group-tour-build-step-menu')
      item.remove()

      openSheet('name')
      await frames()
      expect(card()!.dataset.testid).toBe('group-tour-build-step-name')
      expect(card()!.textContent).toContain('2 / 3')
      expect(card()!.textContent).toContain('起好后点「下一步」。')
      // The whole sheet stays clickable; both the name field and Next are inside the ring.
      const nameRing = document.querySelector('.product-tour-ring rect')!
      expect(['x', 'y', 'width', 'height'].map((attr) => nameRing.getAttribute(attr))).toEqual(['435', '255', '430', '232'])
      expect(document.querySelectorAll('.product-tour-catcher').length).toBe(4)

      openSheet('members')
      await frames()
      expect(card()!.dataset.testid).toBe('group-tour-build-step-members')
      expect(card()!.textContent).toContain('3 / 3')
      expect(card()!.textContent).toContain('不选人也能直接创建')
      // Lit: only 创建群聊 (768…860), not the whole footer.
      const ring = document.querySelector('.product-tour-ring rect')!
      expect([ring.getAttribute('x'), ring.getAttribute('width')]).toEqual(['763', '102'])

      // Cancelled: back to step 1.
      document.querySelector('[data-testid="create-group-modal"]')!.remove()
      await frames()
      expect(card()!.dataset.testid).toBe('group-tour-build-step-menu')
      expect(io.save).toHaveBeenCalledOnce()
    } finally { h.cleanup() }
  })

  it('结束引导 stores it and the build steps do not come back', async () => {
    const h = await mount()
    try {
      await waitForCondition(() => !!card(), 'build card shown')
      await clickElement(card()!.querySelector('button')!)
      expect(io.save).toHaveBeenCalledWith('owner-1', { buildEnded: true })
      expect(card()).toBeNull()
    } finally { h.cleanup() }
  })

  it('auto-shows once per account on no other condition: groups owned or not, once shown it never comes back', async () => {
    // Owning a group does not hold it back…
    publishSidebarChatSignals({ listedGroups: new Set(['mine']), latestGroup: 'mine' })
    let h = await mount()
    await waitForCondition(() => card()?.dataset.testid === 'group-tour-build-step-menu', 'build card shown')
    h.cleanup()
    // …and after it showed, having no group at all (every group deleted) does not bring it back.
    expect(io.state).toEqual({ buildEnded: true, insideSeen: false })
    publishSidebarChatSignals({ listedGroups: new Set(), latestGroup: null })
    h = await mount()
    expect(card()).toBeNull()
    h.cleanup()
  })

  it('does not show before the progress is read, nor before the sample is read', async () => {
    io.state = null
    let h = await mount()
    expect(card()).toBeNull()
    h.cleanup()
    io.state = { buildEnded: false, insideSeen: false }
    io.sampleWaiting = null
    h = await mount()
    expect(card()).toBeNull()
    h.cleanup()
  })

  it('waits while the sample group is in the list (its shade would cover the sample row), and shows once it is gone', async () => {
    io.sampleWaiting = true
    const h = await mount()
    try {
      expect(card()).toBeNull()
      expect(document.querySelector('.product-tour-shade')).toBeNull()
      expect(io.save).not.toHaveBeenCalled()
      io.sampleWaiting = false
      await h.render(createNode(GroupTour, { userId: 'owner-1', request: null }))
      await waitForCondition(() => card()?.dataset.testid === 'group-tour-build-step-menu', 'build card shown')
    } finally { h.cleanup() }
  })

  it('created: lands in the new group and goes on with the four steps; a missing target drops out of the count', async () => {
    const agent = el('button', box(80, 40, 120, 28), { 'data-inner-head-create': '' })
    const composer = el('div', box(400, 600, 600, 80), { 'data-chat-composer-host': '' })
    const capsule = el('span', box(600, 8, 100, 24), { 'data-testid': 'conversation-capsule' })
    document.body.append(agent, composer, capsule)
    const h = await mount()
    try {
      await waitForCondition(() => card()?.dataset.testid === 'group-tour-build-step-menu', 'build card shown')
      await act(async () => {
        publishSidebarChatSignals({ listedGroups: new Set(['other', 'new']), latestGroup: 'new' })
        publishSidebarChatView({ focusedChatId: 'new', groups: [] })
      })
      await frames(6)
      await waitForCondition(() => card()?.dataset.testid === 'group-tour-inside-step-agent', 'inside card shown')
      expect(io.save).toHaveBeenCalledWith('owner-1', { insideSeen: true })
      // No topic row in a new group: counted out from the start, three steps.
      expect(card()!.textContent).toContain('1 / 3')
      expect(card()!.textContent).toContain('在群里建智能体')
      await clickElement(document.querySelector('[data-testid="group-tour-inside-next"]')!)
      expect(card()!.dataset.testid).toBe('group-tour-inside-step-mention')
      await clickElement(document.querySelector('[data-testid="group-tour-inside-next"]')!)
      await frames()
      expect(card()!.dataset.testid).toBe('group-tour-inside-step-details')
      expect(card()!.textContent).toContain('3 / 3')
      await clickElement(document.querySelector('[data-testid="group-tour-inside-next"]')!)
      expect(card()).toBeNull()
      // 完成: the done card goes into the top-right deck, with 拉人进群.
      expect(io.notify).toHaveBeenCalledOnce()
      const notice = io.notify.mock.calls[0][0] as { key: string; ongoing: boolean; title: () => string; action: { label: () => string } }
      expect(notice.ongoing).toBe(true)
      expect(notice.title()).toBe('群导览完成')
      expect(notice.action.label()).toBe('拉人进群')
    } finally { h.cleanup() }
  })

  it('a group I was added to counts: its first time on screen shows the four steps; once seen, not again', async () => {
    document.body.append(el('button', box(80, 40, 120, 28), { 'data-inner-head-create': '' }), el('div', box(400, 600, 600, 80), { 'data-chat-composer-host': '' }))
    publishSidebarChatSignals({ listedGroups: new Set(['theirs']), latestGroup: 'theirs' })
    publishSidebarChatView({ focusedChatId: 'theirs', groups: [] })
    let h = await mount()
    try {
      await waitForCondition(() => card()?.dataset.testid === 'group-tour-inside-step-agent', 'inside card shown')
      expect(card()!.querySelector('[data-testid="group-tour-inside-skip"]')?.textContent).toBe('结束引导')
    } finally { h.cleanup() }
    io.state = { buildEnded: false, insideSeen: true }
    h = await mount()
    expect(card()).toBeNull()
    h.cleanup()
  })

  it('群导览 from outside a group: opens the latest group and starts there on 在群里建智能体; with no group, builds one', async () => {
    document.body.append(el('button', box(80, 40, 120, 28), { 'data-inner-head-create': '' }), el('div', box(400, 600, 600, 80), { 'data-chat-composer-host': '' }))
    io.state = { buildEnded: true, insideSeen: true }
    publishSidebarChatSignals({ listedGroups: new Set(['00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000a2']), latestGroup: '00000000-0000-4000-8000-0000000000a2' })
    const harness = createReactHarness()
    await harness.render(createNode(GroupTour, { userId: 'owner-1', request: { at: 1 } }))
    try {
      await frames()
      expect(card()).toBeNull()
      expect(io.follow).toHaveBeenCalledOnce()
      expect(io.follow.mock.calls[0][0]).toContain('00000000-0000-4000-8000-0000000000a2')
      await act(async () => { publishSidebarChatView({ focusedChatId: '00000000-0000-4000-8000-0000000000a2', groups: [] }) })
      await frames(6)
      await waitForCondition(() => card()?.dataset.testid === 'group-tour-inside-step-agent', 'inside card shown')
    } finally { harness.cleanup() }
    io.follow.mockClear()
    publishSidebarChatView({ focusedChatId: null, groups: [] })
    publishSidebarChatSignals({ listedGroups: new Set(), latestGroup: null })
    const again = createReactHarness()
    await again.render(createNode(GroupTour, { userId: 'owner-1', request: { at: 2 } }))
    try {
      await waitForCondition(() => card()?.dataset.testid === 'group-tour-build-step-menu', 'build card shown')
      expect(io.follow).not.toHaveBeenCalled()
    } finally { again.cleanup() }
  })
})
