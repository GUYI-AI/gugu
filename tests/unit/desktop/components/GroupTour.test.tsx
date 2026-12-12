// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clickElement, createNode, createReactHarness } from '../../../support/testHarness'

const io = vi.hoisted(() => ({
  save: vi.fn(async () => {}), remember: vi.fn(), notify: vi.fn(), dismiss: vi.fn(), follow: vi.fn(),
  readNotices: vi.fn<() => Array<{ key: string; ongoing: true; deferred: boolean }>>(() => []),
  readStar: vi.fn<() => Promise<{ shownAt: number } | null>>(async () => null), recordStar: vi.fn(async () => {}),
}))
vi.mock('../../../../apps/desktop/src/lib/productTour', async (original) => ({
  ...await original<Record<string, unknown>>(), saveProductTourState: io.save, rememberProductTourState: io.remember,
}))
vi.mock('../../../../apps/desktop/src/lib/notices', () => ({ notify: io.notify, dismissNotice: io.dismiss, persistentNotices: { read: io.readNotices, subscribe: vi.fn(() => vi.fn()) } }))
vi.mock('../../../../apps/desktop/src/lib/githubStar', async (original) => ({
  ...await original<Record<string, unknown>>(), readGithubStarState: io.readStar, recordStarShown: io.recordStar,
}))
vi.mock('../../../../apps/desktop/src/lib/guguLinks', () => ({ followLink: io.follow }))
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ identityDb: {} }))
// The primitive owns floating geometry; this suite measures the workflow, not jsdom's zero-sized layout.
vi.mock('../../../../apps/desktop/src/components/ui/Popover', () => ({
  Popover: { Arrow: () => null, Root: ({ children }: { children: unknown }) => children, Portal: ({ children }: { children: unknown }) => children,
    Positioner: ({ children, side, align }: { children: unknown; side: string; align: string }) => createNode('div', { 'data-side': side, 'data-align': align }, children as never),
    Popup: ({ children, ...props }: { children: unknown; 'data-testid'?: string; role?: string; ref?: import('react').Ref<HTMLElement> }) => createNode('section', { ref: props.ref, tabIndex: -1, 'data-testid': props['data-testid'], role: props.role }, children as never) },
}))
const { ProductTour } = await import('../../../../apps/desktop/src/components/productTour/ProductTour')
const { TOUR_STEPS } = await import('../../../../apps/desktop/src/lib/productTour')
const { GROUP_BUILD_STEPS, GROUP_INSIDE_STEPS } = await import('../../../../apps/desktop/src/lib/groupTour')
const { UI_EVENTS } = await import('../../../../apps/desktop/src/lib/uiEvents')
type TourStepId = import('../../../../apps/desktop/src/lib/productTour').TourStepId
const { setProductTourCreation, TOUR_AGENT_SPLIT, TOUR_GROUP_CREATED, TOUR_TASK_CREATED, productTourTaskCreated, publishProductTourResult, readProductTourTask } = await import('../../../../apps/desktop/src/lib/productTourTask')
const { readComposerVerb, setComposerVerb } = await import('../../../../apps/desktop/src/lib/composerVerbBridge')
const { composerDrafts } = await import('../../../../apps/desktop/src/session/renderer/features/sessions/composer-drafts')
const { GroupTour } = await import('../../../../apps/desktop/src/components/productTour/GroupTour')
const { findGroupBuildTarget } = await import('../../../../apps/desktop/src/components/productTour/groupTourTargets')
const { notifyGroupTourDone, offerGithubStar, afterGithubStar } = await import('../../../../apps/desktop/src/components/productTour/githubStarNotice')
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
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  await i18n.changeLanguage('zh-CN')
  sidebar = el('div', box(60, 0, 260, 700), { 'data-region': 'left-sidebar' })
  plus = el('button', box(280, 52, 32, 32), { 'data-testid': 'sidebar-create-menu' })
  sidebar.append(plus)
  document.body.append(sidebar)
  publishSidebarChatSignals({ listedGroups: new Set(['other']), latestGroup: 'other' })
  publishSidebarChatView({ focusedChatId: null, groups: [] })
})
afterEach(() => {
  setComposerVerb(GROUP, null)
  composerDrafts.discard(`task:${GROUP}`)
  document.body.replaceChildren()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

const frames = async (count = 3) => { for (let at = 0; at < count; at++) await act(async () => { await new Promise<void>((resolve) => requestAnimationFrame(() => resolve())) }) }
const card = () => document.querySelector<HTMLElement>('[data-testid^="product-tour-step-"][role="dialog"]')
const GROUP = '00000000-0000-4000-8000-0000000000a1'
const button = (kind: string) => document.querySelector<HTMLButtonElement>(`[data-testid="product-tour-${kind}"]`)
async function mount(replay = false, start: TourStepId = 'menu', chatId?: string, legacy = false, launch?: { cardId: string; sessionId: string }) {
  const harness = createReactHarness()
  const done = vi.fn()
  await harness.render(createNode(ProductTour, { userId: 'owner-1', steps: legacy ? [...GROUP_BUILD_STEPS, ...GROUP_INSIDE_STEPS] : TOUR_STEPS, start, chatId, launch, replay, onDone: done }))
  await frames()
  return { ...harness, done }
}
function announce(type: string, chatId = GROUP) {
  return act(async () => { window.dispatchEvent(new CustomEvent(type, { detail: { chatId } })) })
}
function groupUI(withTopic = true) {
  const agent = el('button', box(80, 40, 120, 28), { 'data-inner-head-create': '' })
  const message = el('div', box(400, 600, 600, 80), { 'data-chat-composer-host': '' })
  const details = el('span', box(600, 8, 100, 24), { 'data-testid': 'conversation-capsule' })
  const open = vi.fn(() => {
    setComposerVerb(GROUP, 'task', undefined, { name: 'Test group', joinable: true })
    const layer = el('div', box(400, 500, 600, 200), { 'data-agent-creation-layer': GROUP })
    layer.append(el('div', box(400, 590, 600, 100), { 'data-testid': 'group-agent-creation-composer' }))
    document.body.append(layer)
  })
  agent.addEventListener('click', open)
  const column = document.createElement('div')
  column.dataset.innerSidebarChat = GROUP
  column.append(agent)
  const slot = document.createElement('div')
  slot.dataset.chatSlot = GROUP
  slot.append(message)
  if (withTopic) slot.append(el('div', box(500, 300, 200, 28), { 'data-testid': 'topic-anchor-row' }))
  document.body.append(column, slot, details)
  return { agent, open }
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

describe('Tour V2: one real group and task, then recognition', () => {
  it('shows six steps for the first-agent guide', async () => {
    const h = await mount()
    try {
      expect(card()?.textContent).toContain('1 / 6')
      await act(async () => openSheet('name')); await frames()
      expect(card()?.textContent).toContain('2 / 6')
      await act(async () => openSheet('members')); await frames()
      expect(card()?.textContent).toContain('3 / 6')
    } finally { h.cleanup() }
  })

  it('follows the real three build steps, lights the whole name sheet, and cannot skip the actual creation', async () => {
    const h = await mount()
    try {
      expect(card()?.dataset.testid).toBe('product-tour-step-menu')
      expect(card()?.textContent).toContain('1 / 6')
      expect([...card()!.querySelectorAll('button')].map(b => b.textContent)).toEqual(['结束引导'])
      const item = el('button', box(200, 90, 160, 32), { 'data-testid': 'sidebar-create-create-group' })
      await act(async () => { document.body.append(item) }); await frames()
      expect(document.querySelector('.product-tour-ring rect')?.getAttribute('x')).toBe('199')
      item.remove()
      await act(async () => openSheet('name')); await frames()
      expect(card()?.dataset.testid).toBe('product-tour-step-name')
      expect(card()?.textContent).toContain('起好后点「下一步」。')
      const ring = document.querySelector('.product-tour-ring rect')!
      expect(['x', 'y', 'width', 'height'].map(a => ring.getAttribute(a))).toEqual(['399', '199', '478', '302'])
      expect(findGroupBuildTarget()?.getRect?.()).toMatchObject({ x: 440, y: 260, width: 420, height: 222 })
      expect(document.querySelectorAll('.product-tour-catcher')).toHaveLength(4)
      await act(async () => openSheet('members')); await frames()
      expect(card()?.textContent).toContain('不选人也能直接创建')
      expect(document.querySelector('.product-tour-ring rect')?.getAttribute('width')).toBe('94')
      await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
      expect(card()?.dataset.testid).toBe('product-tour-step-members')
      await act(async () => document.querySelector('[data-testid="create-group-modal"]')!.remove()); await frames()
      expect(card()?.dataset.testid).toBe('product-tour-step-menu')
    } finally { h.cleanup() }
  })

  it('leaves a composing Escape to the group-name input but still handles an ordinary Escape', async () => {
    const h = await mount()
    try {
      await act(async () => openSheet('name')); await frames()
      const input = document.querySelector('[data-testid="create-group-name"]')!
      expect(card()?.dataset.testid).toBe('product-tour-step-name')
      for (const options of [{ isComposing: true }, { keyCode: 229 }]) {
        const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...options })
        await act(async () => input.dispatchEvent(event))
        expect(event.defaultPrevented).toBe(false)
        expect(card()?.dataset.testid).toBe('product-tour-step-name')
        expect(h.done).not.toHaveBeenCalled()
      }
      await act(async () => { document.querySelector('[data-testid="create-group-modal"]')!.remove() }); await frames()
      await act(async () => plus.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
      expect(h.done).toHaveBeenCalledExactlyOnceWith('skipped')
    } finally { h.cleanup() }
  })

  it.each([undefined, '积分已用完', '设备离线'])('uses one real group and card, then completes without dimming (failure=%s)', async (failure) => {
    const ui = groupUI(false)
    const scroller = el('div', box(60, 80, 260, 550), { 'data-region': 'sidebar-scroll' })
    scroller.append(el('div', box(66, 84, 245, 52), { 'data-chat-row': GROUP, 'data-chat-kind': 'group' }))
    sidebar.append(scroller,
      el('button', box(60, 667, 100, 28), { 'data-testid': 'me-menu-trigger' }))
    const shell = el('div', box(0, 0, 1280, 720), { 'data-workspace-shell': '' })
    let edgeX = 310
    const edge = el('div', () => box(edgeX, 0, 16, 720)(), { 'data-sidebar-resize-handle': '' })
    shell.append(sidebar, edge)
    document.body.append(shell)
    const request = vi.fn((event: Event) => {
      if ((event as CustomEvent<{ chatId: string }>).detail.chatId === GROUP) ui.open()
    })
    window.addEventListener(UI_EVENTS.createAgentInGroup, request)
    const scope = document.querySelector(`[data-chat-slot="${GROUP}"]`)!
    const agents = el('div', box(80, 160, 160, 80), { 'data-inner-sidebar-section': 'agents' })
    const draggedRow = el('div', box(80, 164, 160, 20), { 'data-session-id': 'guided-session' })
    agents.append(draggedRow)
    ui.agent.after(agents)
    const addMessage = (id: string, attrs: Record<string, string>) => {
      const row = el('div', box(500, 260, 280, 120), { 'data-msg-id': id })
      row.append(el('div', box(500, 260, 280, 100), attrs))
      scope.append(row)
    }
    addMessage('guided-card', { 'data-testid': 'composer-card' })
    addMessage('guided-reply', { 'data-message-bubble': '' })
    const h = await mount()
    try {
      await announce(TOUR_GROUP_CREATED); await frames()
      expect(request).toHaveBeenCalledOnce()
      expect(card()?.dataset.testid).toBe('product-tour-step-task')
      expect(card()?.textContent).toContain('4 / 6')
      expect(readProductTourTask('another-group')).toBeUndefined()
      expect(button('next')).toBeNull()
      const launch = { cardId: 'guided-card', sessionId: 'guided-session' }
      await act(async () => productTourTaskCreated('another-group', launch)); await frames()
      expect(card()?.dataset.testid).toBe('product-tour-step-task')
      await act(async () => productTourTaskCreated(GROUP, launch)); await frames()
      expect(card()?.dataset.testid).toBe('product-tour-step-working')
      expect(card()?.textContent).toContain('5 / 6')
      expect(document.querySelector('.product-tour-shade')).toBeNull()
      expect(button('next')).toBeNull()
      expect(h.done).not.toHaveBeenCalled()
      await act(async () => publishProductTourResult(GROUP, launch, { cardId: launch.cardId, agentName: 'Agent 1',
        ...(failure ? { failure, ...(failure === '设备离线' ? { offline: true as const } : {}) } : { replyId: 'guided-reply' }) })); await frames()
      expect(card()?.textContent).toContain('6 / 6')
      expect(card()?.textContent).toContain(failure === '设备离线' ? '等电脑上线' : failure ? '还没做成' : '结果到了')
      expect(document.querySelector('.product-tour-shade')).toBeNull()
      expect(button('next')?.textContent).toBe('下一步')
      expect(h.done).not.toHaveBeenCalled()
      await clickElement(button('next')!); await frames()
      expect(card()?.textContent).toContain('认识界面 1 / 4')
      expect(card()?.textContent).toContain('群和对话都在左边')
      await clickElement(button('next')!); await frames()
      expect(card()?.textContent).toContain('认识界面 2 / 4')
      const pointer = (type: string, x: number) => new PointerEvent(type, { button: 0, bubbles: true, pointerId: 1, clientX: x })
      const yielding = () => document.documentElement.hasAttribute('data-product-tour-dragging')
      if (failure) {
        await clickElement(button('next')!); await frames()
      } else {
        await act(async () => edge.dispatchEvent(pointer('pointerdown', edgeX)))
        expect(yielding()).toBe(true)
        await act(async () => window.dispatchEvent(pointer('pointerup', edgeX))); await frames()
        expect(card()?.textContent).toContain('认识界面 2 / 4')
        expect(yielding()).toBe(false)
        await act(async () => edge.dispatchEvent(pointer('pointerdown', edgeX)))
        edgeX += 50
        await act(async () => window.dispatchEvent(pointer('pointerup', edgeX))); await frames()
      }
      expect(card()?.textContent).toContain('认识界面 3 / 4')
      expect(card()?.textContent).toContain('按住 Agent 1，拖到右边边缘再松开')
      const drag = (kind: string) => new Event(kind, { bubbles: true })
      const split = (sessionId: string) => window.dispatchEvent(new CustomEvent(TOUR_AGENT_SPLIT, { detail: { chatId: GROUP, sessionId } }))
      if (failure) {
        await clickElement(button('next')!); await frames()
      } else {
        await act(async () => { split(launch.sessionId); draggedRow.dispatchEvent(drag('dragstart')) })
        expect(yielding()).toBe(true)
        await act(async () => { split('other-session'); draggedRow.dispatchEvent(drag('dragend')) }); await frames()
        expect(card()?.textContent).toContain('认识界面 3 / 4')
        expect(yielding()).toBe(false)
        await act(async () => { draggedRow.dispatchEvent(drag('dragstart')); split(launch.sessionId) }); await frames()
      }
      expect(card()?.textContent).toContain('认识界面 4 / 4')
      expect(button('skip')).toBeNull()
      expect(button('next')?.textContent).toBe('完成')
      expect(h.done).not.toHaveBeenCalled()
      if (failure === '设备离线') {
        await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
        expect(h.done).toHaveBeenCalledExactlyOnceWith('skipped')
      } else {
        await clickElement(button('next')!)
        expect(h.done).toHaveBeenCalledExactlyOnceWith('done', !failure)
      }
    } finally {
      window.removeEventListener(UI_EVENTS.createAgentInGroup, request)
      h.cleanup()
    }
  })

  it.each([true, false])('resumes the exact row label or skips an absent row (%s)', async (present) => {
    const ui = groupUI(false)
    const agents = el('div', box(80, 160, 160, 80), { 'data-inner-sidebar-section': 'agents' })
    const row = el('div', box(80, 164, 160, 20), { 'data-session-id': present ? 'my-session' : 'other-session' })
    const label = el('span', box(80, 164, 150, 20), { 'data-sidebar-session-title': '' })
    label.textContent = '正在生成名称…'
    row.append(label)
    agents.append(row)
    ui.agent.after(agents)
    sidebar.append(el('button', box(60, 667, 100, 28), { 'data-testid': 'me-menu-trigger' }))
    const h = await mount(true, 'interfaceSplit', GROUP, false, { sessionId: 'my-session', cardId: 'my-card' })
    try {
      expect(card()?.textContent).toContain(present ? '按住 正在生成名称…，拖到右边边缘再松开' : '认识界面 4 / 4')
      expect(h.done).not.toHaveBeenCalled()
    } finally { h.cleanup() }
  })

  it('keeps initial installation copy and shows the device during a retried installation and the notice title on refusal', async () => {
    const ui = groupUI(false)
    const open = () => ui.open()
    window.addEventListener(UI_EVENTS.createAgentInGroup, open)
    const h = await mount(false, 'task', GROUP)
    try {
      const task = readProductTourTask(GROUP)!
      await act(async () => setProductTourCreation?.(task, { installing: 'Codex' }))
      expect(card()?.textContent).toContain('Codex 还在安装，装好后发送键会自动亮起')
      expect(document.documentElement.hasAttribute('data-product-tour-active')).toBe(true)
      await act(async () => {
        const layer = document.querySelector<HTMLElement>('[data-agent-creation-layer]')!
        layer.parentElement!.getBoundingClientRect = box(400, 10, 600, 700)
        place(layer.querySelector<HTMLElement>('[data-testid="group-agent-creation-composer"]')!, box(0, 0, 0, 0))
        setProductTourCreation?.(task, { sending: true, installing: 'Codex', device: 'Lab Mac' })
      })
      await frames()
      expect(card()?.textContent).toContain('正在建智能体')
      expect(card()?.textContent).toContain('正在 Lab Mac 上装 Codex，装好就接着建')
      const retry = vi.fn()
      await act(async () => {
        place(document.querySelector<HTMLElement>('[data-testid="group-agent-creation-composer"]')!, box(400, 590, 600, 100))
        setProductTourCreation?.(task, { failed: true, retry, noticeTitle: '用户可见的错误标题' })
      })
      await frames()
      expect(card()?.querySelector('h2')?.textContent).toBe('没建成：用户可见的错误标题')
      expect(button('skip')).not.toBeNull()
      expect(button('next')?.textContent).toBe('重试')
      await clickElement(button('next')!)
      expect(retry).toHaveBeenCalledOnce()
    } finally { window.removeEventListener(UI_EVENTS.createAgentInGroup, open); h.cleanup() }
  })

  it.each(['retry', 'confirm'] as const)('keeps the tour usable without an automatic resend when the host disappears (%s)', async (waiting) => {
    const ui = groupUI(false)
    const open = () => ui.open()
    window.addEventListener(UI_EVENTS.createAgentInGroup, open)
    const h = await mount(false, 'task', GROUP)
    try {
      const task = readProductTourTask(GROUP)!
      await act(async () => setProductTourCreation(task, { waiting, device: 'Lab Mac' }))
      expect(card()?.querySelector('h2')?.textContent).toBe('等 Lab Mac 连上')
      expect(card()?.textContent).toContain(waiting === 'retry' ? '连上后点重试' : '连上后会接着建，不用重发')
      expect(button('next')).toBeNull()
      expect(button('skip')?.textContent).toBe('结束引导')
      const retry = vi.fn()
      if (waiting === 'retry') {
        await act(async () => setProductTourCreation(task, { waiting, device: 'Lab Mac', retry }))
        expect(retry).not.toHaveBeenCalled()
        await clickElement(button('next')!)
        expect(retry).toHaveBeenCalledOnce()
      } else {
        await clickElement(button('skip')!)
        expect(h.done).toHaveBeenCalledExactlyOnceWith('skipped')
      }
    } finally { window.removeEventListener(UI_EVENTS.createAgentInGroup, open); h.cleanup() }
  })

  it('does not release the import notice while Star is visible', async () => {
    const importing = vi.fn()
    let update: (() => void) | undefined
    let visible = true
    io.readNotices.mockImplementation(() => visible ? [{ key: 'gugu.githubStar', ongoing: true, deferred: false }] : [])
    const { persistentNotices } = await import('../../../../apps/desktop/src/lib/notices')
    vi.mocked(persistentNotices.subscribe).mockImplementation(listener => { update = listener; return () => { update = undefined } })
    try {
      const detach = afterGithubStar?.(Promise.resolve(), importing)
      await Promise.resolve(); await Promise.resolve()
      expect(importing).not.toHaveBeenCalled()
      visible = false; update?.()
      expect(importing).toHaveBeenCalledOnce()
      detach?.()
    } finally { io.readNotices.mockImplementation(() => []) }
  })

  it('does not say the guided agent is working if the existing create path had no group card', async () => {
    const ui = groupUI(false)
    const open = () => ui.open()
    window.addEventListener(UI_EVENTS.createAgentInGroup, open)
    const h = await mount(false, 'task', GROUP)
    try {
      expect(card()?.dataset.testid).toBe('product-tour-step-task')
      await act(async () => productTourTaskCreated(GROUP)); await frames()
      expect(card()).toBeNull()
      expect(h.done).toHaveBeenCalledExactlyOnceWith('skipped')
    } finally { window.removeEventListener(UI_EVENTS.createAgentInGroup, open); h.cleanup() }
  })

  it('Help replay Next on step 4 opens the composer; step 5 waits for a successful send', async () => {
    const ui = groupUI()
    const h = await mount(true, 'agent', GROUP, true)
    try {
      expect(button('next')).not.toBeNull()
      await clickElement(button('next')!); await frames()
      expect(ui.open).toHaveBeenCalledOnce()
      expect(readComposerVerb(GROUP)).toBe('task')
      composerDrafts.set(`task:${GROUP}`, 'my existing draft')
      expect(card()?.dataset.testid).toBe('product-tour-step-task')
      expect(readProductTourTask(GROUP)?.prompt).toContain('说明.md')
      expect(button('next')).toBeNull()
      await announce(TOUR_TASK_CREATED, 'another-group'); await frames()
      expect(card()?.dataset.testid).toBe('product-tour-step-task')
      expect(readComposerVerb(GROUP)).toBe('task')
      expect(composerDrafts.get(`task:${GROUP}`)).toBe('my existing draft')
      await announce(TOUR_TASK_CREATED); await frames()
      expect(card()?.dataset.testid).toBe('product-tour-step-details')
      expect(button('previous')).toBeNull()
      expect(h.done).not.toHaveBeenCalled()
    } finally { h.cleanup() }
  })

  it.each([
    ['zh-CN', '把这个文件夹看一遍，写一份说明：里面有什么、各部分干什么用，存成 说明.md。'],
    ['en-US', 'Read through this folder and write a guide explaining what is in it and what each part does. Save it as README.md.'],
  ])('resumes an interrupted task in the real composer with the %s prompt', async (locale, prompt) => {
    await i18n.changeLanguage(locale)
    const ui = groupUI()
    const h = await mount(true, 'task', GROUP, true)
    try {
      expect(ui.open).toHaveBeenCalledOnce()
      expect(card()?.dataset.testid).toBe('product-tour-step-task')
      expect(readProductTourTask(GROUP)?.prompt).toBe(prompt)
      expect(card()?.textContent).toContain(prompt)
      await clickElement(button('skip')!)
      expect(io.save).toHaveBeenLastCalledWith('owner-1', { step: 'task', status: 'skipped', chatId: GROUP })
      expect(h.done).toHaveBeenCalledWith('skipped')
    } finally { h.cleanup() }
  })

  it('a standalone group replay goes from creation directly to details and finishes without overwriting full progress', async () => {
    groupUI()
    publishSidebarChatSignals({ listedGroups: new Set([GROUP]), latestGroup: GROUP })
    publishSidebarChatView({ focusedChatId: GROUP, groups: [] })
    const h = createReactHarness()
    try {
      await h.render(createNode(GroupTour, { userId: 'owner-1', request: { at: 1 } })); await frames()
      const firstCount = card()?.textContent
      await clickElement(button('next')!); await frames()
      expect(card()?.dataset.testid).toBe('product-tour-step-task')
      await announce(TOUR_TASK_CREATED); await frames()
      expect(card()?.dataset.testid).toBe('product-tour-step-details')
      await clickElement(button('next')!); await frames()
      expect(io.save).not.toHaveBeenCalled()
      expect(io.remember).not.toHaveBeenCalled()
      expect(firstCount).toContain('1 / 3')
      expect(io.notify).toHaveBeenCalledOnce()
      expect(io.notify.mock.calls[0][0].key).toBe('group-tour-done')
      expect(card()).toBeNull()
    } finally { h.cleanup() }
  })

  it('publishes the full-tour Star before a standalone completion if the Star is still arriving', async () => {
    groupUI()
    publishSidebarChatSignals({ listedGroups: new Set([GROUP]), latestGroup: GROUP })
    publishSidebarChatView({ focusedChatId: GROUP, groups: [] })
    let resolve!: (value: null) => void
    io.readStar.mockReturnValueOnce(new Promise<null>((ready) => { resolve = ready }))
    const star = offerGithubStar('owner-1')
    const h = createReactHarness()
    try {
      await h.render(createNode(GroupTour, { userId: 'owner-1', request: { at: 1 } })); await frames()
      await clickElement(button('next')!); await frames()
      expect(card()?.dataset.testid).toBe('product-tour-step-task')
      await announce(TOUR_TASK_CREATED); await frames()
      expect(card()?.dataset.testid).toBe('product-tour-step-details')
      await clickElement(button('next')!); await frames()
      expect(card()).toBeNull()
      expect(io.notify).not.toHaveBeenCalled()
      await act(async () => { resolve(null); await star })
      expect(io.notify.mock.calls.map(([notice]) => notice.key)).toEqual(['gugu.githubStar', 'group-tour-done'])
      expect(io.notify.mock.calls[1][0].title()).toBe('群导览完成')
      expect(io.notify.mock.calls[1][0].action.label()).toBe('拉人进群')
    } finally { resolve(null); await star; h.cleanup() }
  })

  it.each([
    { deferred: false, order: ['gugu.githubStar', 'group-tour-done'], dismissed: [['group-tour-done']] },
    { deferred: true, order: ['gugu.githubStar'], dismissed: [] },
  ])('keeps a later Star below a visible completion without reopening a deferred one ($deferred)', async ({ deferred, order, dismissed }) => {
    const completion = { key: 'group-tour-done', ongoing: true, deferred } as const
    notifyGroupTourDone('owner-1', completion)
    io.notify.mockClear()
    io.readNotices.mockReturnValueOnce([completion])
    await offerGithubStar('owner-1')
    expect(io.notify.mock.calls.map(([notice]) => notice.key)).toEqual(order)
    expect(io.dismiss.mock.calls).toEqual(dismissed)
  })

  it('still publishes group completion if the pending Star lookup fails', async () => {
    const error = new Error('could not read the Star preference')
    io.readStar.mockRejectedValueOnce(error)
    const star = offerGithubStar('owner-1')
    notifyGroupTourDone('owner-1', { key: 'group-tour-done', ongoing: true })
    await expect(star).rejects.toBe(error)
    expect(io.notify.mock.calls.map(([notice]) => notice.key)).toEqual(['group-tour-done'])
  })

  it('ending saves the one productTour progress and group guides never auto-show afterward', async () => {
    const h = await mount()
    await clickElement(button('skip')!)
    expect(io.save).toHaveBeenLastCalledWith('owner-1', { step: 'menu', status: 'skipped' })
    h.cleanup()
    const replay = createReactHarness()
    await replay.render(createNode(GroupTour, { userId: 'owner-1', request: null }))
    expect(card()).toBeNull()
    replay.cleanup()
  })

  it('an added group is no longer an automatic second guide, but explicit Help still replays it', async () => {
    groupUI()
    publishSidebarChatSignals({ listedGroups: new Set([GROUP]), latestGroup: GROUP })
    publishSidebarChatView({ focusedChatId: GROUP, groups: [] })
    const h = createReactHarness()
    try {
      await h.render(createNode(GroupTour, { userId: 'owner-1', request: null })); await frames()
      expect(card()).toBeNull()
      await h.render(createNode(GroupTour, { userId: 'owner-1', request: { at: 1 } })); await frames()
      expect(card()?.dataset.testid).toBe('product-tour-step-agent')
      expect(button('skip')?.textContent).toBe('结束引导')
    } finally { h.cleanup() }
  })

  it('Help outside a group opens the latest real group at 1 / 3; with no group it starts at the real +', async () => {
    groupUI(false)
    publishSidebarChatSignals({ listedGroups: new Set([GROUP]), latestGroup: GROUP })
    const h = createReactHarness()
    try {
      await h.render(createNode(GroupTour, { userId: 'owner-1', request: { at: 1 } })); await frames()
      expect(io.follow.mock.calls[0]?.[0]).toContain(GROUP)
      expect(card()).toBeNull()
      await act(async () => publishSidebarChatView({ focusedChatId: GROUP, groups: [] })); await frames()
      expect(card()?.dataset.testid).toBe('product-tour-step-agent')
      expect(card()?.textContent).toContain('1 / 3')
    } finally { h.cleanup() }
    publishSidebarChatView({ focusedChatId: null, groups: [] })
    publishSidebarChatSignals({ listedGroups: new Set(), latestGroup: null })
    const empty = createReactHarness()
    try {
      await empty.render(createNode(GroupTour, { userId: 'owner-1', request: { at: 2 } })); await frames()
      expect(card()?.dataset.testid).toBe('product-tour-step-menu')
    } finally { empty.cleanup() }
  })
})
