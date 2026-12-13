import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ProductTour } from '@/components/productTour/ProductTour'
import { TOUR_STEPS } from '@/lib/productTour'
import { readProductTourTask, setProductTourCreation } from '@/lib/productTourTask'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { i18n } from '@/i18n'
import '@/styles/tokens.css'

vi.mock('@/lib/productTour', async (original) => ({
  ...await original<Record<string, unknown>>(), saveProductTourState: vi.fn(async () => {}), rememberProductTourState: vi.fn(),
}))
vi.mock('@/lib/guguLinks', () => ({ followLink: vi.fn() }))

const capture = import.meta.env.VITE_Q696_CAPTURE
const chatId = '00000000-0000-4000-8000-000000000674'
const launch = { sessionId: 'tour-test-session', cardId: 'tour-test-card' }
const pos = (left: number, top: number, width: number, height: number) => ({ position: 'fixed' as const, left, top, width, height })

it.each(['task', 'working', 'interfaceChats', 'interfaceResize', 'interfaceSplit', 'interfaceAvatar'] as const)('measures the real guide ring and actions at %s', async (step) => {
  await page.viewport(1200, 820)
  await i18n.changeLanguage('zh-CN')
  const theme = document.documentElement.dataset.theme
  document.documentElement.dataset.theme = 'light'
  const harness = createReactHarness()
  const done = vi.fn()
  try {
    await renderWithAppProviders(harness, <>
      <div data-workspace-shell="" style={{ ...pos(0, 0, 1200, 820), background: 'var(--bg)', color: 'var(--fg)' }}>
        <aside data-region="left-sidebar" style={{ ...pos(30, 28, 180, 735), background: 'var(--muted)' }}>
          <div data-region="sidebar-scroll" style={pos(32, 60, 174, 550)}>
            <button data-chat-kind="private" data-chat-row="direct" style={pos(44, 90, 152, 44)}>白石</button>
            <button data-chat-kind="group" data-chat-row={chatId} style={pos(44, 151, 152, 44)}>项目讨论</button>
            <button data-chat-kind="group" data-chat-row="later-group" style={pos(44, 210, 152, 44)}>设计小组</button>
          </div>
          <button data-testid="me-menu-trigger" style={pos(42, 720, 40, 40)}>我</button>
        </aside>
        <div data-sidebar-resize-handle="" style={pos(199, 28, 22, 735)} />
        <aside data-inner-sidebar-chat={chatId} style={{ ...pos(228, 125, 220, 460), background: 'var(--muted)' }}>
          <section data-inner-sidebar-section="agents" style={pos(238, 240, 200, 95)}>
            <button data-session-id={launch.sessionId} style={pos(244, 278, 184, 32)}>{step === 'task' ? '正在创建…' : 'Codex 1'}</button>
          </section>
        </aside>
        <div style={pos(460, 240, 650, 480)}>
          <section data-agent-creation-layer={chatId}>
            <div data-testid="group-agent-creation-composer" style={pos(485, 620, 580, 130)}>让智能体帮你做什么？</div>
          </section>
        </div>
      </div>
      <ProductTour userId="tour-fixture" steps={TOUR_STEPS} start={step} chatId={chatId}
        launch={step === 'interfaceSplit' || step === 'working' ? launch : undefined} onDone={done} />
    </>)
    if (step === 'task') {
      await act(async () => setProductTourCreation(readProductTourTask(chatId)!, { sending: true }))
    }
    const bubble = page.getByTestId(`product-tour-step-${step}`)
    await expect.element(bubble).toBeVisible()
    const card = bubble.element()
    const arrow = card.querySelector<HTMLElement>('.product-tour-arrow')!
    await expect.poll(() => !card.hasAttribute('data-starting-style') && card.getAnimations({ subtree: true }).every(animation => animation.playState === 'finished')).toBe(true)
    if (capture && (step === 'task' || step === 'working' || step === 'interfaceChats')) {
      await page.screenshot({ path: `__screenshots__/q696/${capture}-${step}.png`, animations: 'disabled', caret: 'hide' })
    }
    const ring = () => {
      const { x,y,width,height } = document.querySelector('.product-tour-ring rect')!.getBoundingClientRect()
      return [x - 1, y - 1, width + 2, height + 2]
    }
    if (step === 'task' || step === 'working' || step === 'interfaceChats') {
      await expectPointingAtTarget(step, card, arrow, ring)
      return
    }
    if (step === 'interfaceAvatar') {
      await expect.element(page.getByTestId('product-tour-skip')).not.toBeInTheDocument()
      await expect.element(page.getByRole('button', { name: '完成', exact: true })).toBeVisible()
      return
    }
    const expected = { interfaceResize: [201, 26, 18, 739], interfaceSplit: [242, 276, 188, 36] }
    await expect.poll(ring).toEqual(expected[step])
    if (step === 'interfaceResize') {
      const edge = document.querySelector('[data-sidebar-resize-handle]')!
      expect(edge.getBoundingClientRect().width).toBe(22)
      expect(document.elementFromPoint(200, 410)).toBe(edge)
      expect(document.elementFromPoint(220, 410)).toBe(edge)
    }
  } finally {
    harness.cleanup()
    if (theme) document.documentElement.dataset.theme = theme
    else delete document.documentElement.dataset.theme
  }
})

async function expectPointingAtTarget(step: 'task' | 'working' | 'interfaceChats', card: Element, arrow: HTMLElement, ring: () => number[]) {
  if (step === 'task' || step === 'working') {
    await expect.poll(ring).toEqual(step === 'task' ? [236, 238, 204, 99] : [242, 276, 188, 36])
  } else if (step === 'interfaceChats') {
    await expect.poll(ring).toEqual([30, 58, 178, 554])
  }
  const target = document.querySelector(step === 'task' ? '[data-inner-sidebar-section="agents"]'
    : step === 'working' ? '[data-session-id]' : '[data-chat-kind="group"]')!.getBoundingClientRect()
  const [x, , width] = ring()
  const tip = arrow.getBoundingClientRect()
  const centerY = (tip.top + tip.bottom) / 2
  expect(arrow.dataset.side).toBe('right')
  expect(tip.left).toBeLessThan(card.getBoundingClientRect().left)
  expect(tip.left - x - width).toBeGreaterThanOrEqual(0)
  expect(tip.left - x - width).toBeLessThan(12)
  expect(centerY).toBeGreaterThanOrEqual(target.top)
  expect(centerY).toBeLessThanOrEqual(target.bottom)
  if (step === 'interfaceChats') {
    await act(async () => {
      document.querySelector<HTMLElement>('[data-region="sidebar-scroll"]')!.style.height = '500px'
      await new Promise(requestAnimationFrame)
      await new Promise(requestAnimationFrame)
    })
    await expect.poll(ring).toEqual([30, 58, 178, 504])
    const resizedTip = arrow.getBoundingClientRect()
    expect((resizedTip.top + resizedTip.bottom) / 2).toBeCloseTo(centerY, 0)
  }
}
