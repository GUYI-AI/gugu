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

const chatId = '00000000-0000-4000-8000-000000000674'
const launch = { sessionId: 'tour-test-session', cardId: 'tour-test-card' }
const pos = (left: number, top: number, width: number, height: number) => ({ position: 'fixed' as const, left, top, width, height })

it.each(['task', 'interfaceChats', 'interfaceResize', 'interfaceSplit', 'interfaceAvatar'] as const)('measures the real guide ring and actions at %s', async (step) => {
  await page.viewport(1200, 820)
  await i18n.changeLanguage('zh-CN')
  const harness = createReactHarness()
  const done = vi.fn()
  try {
    await renderWithAppProviders(harness, <>
      <div data-workspace-shell="" style={pos(0, 0, 1200, 820)}>
        <aside data-region="left-sidebar" style={pos(30, 28, 180, 735)}>
          <div data-region="sidebar-scroll" style={pos(32, 60, 174, 550)}>
            <button data-chat-kind="private" data-chat-row="direct" style={pos(44, 90, 152, 44)}>Direct</button>
            <button data-chat-kind="group" data-chat-row={chatId} style={pos(44, 151, 152, 44)}>First group</button>
            <button data-chat-kind="group" data-chat-row="later-group" style={pos(44, 210, 152, 44)}>Later group</button>
          </div>
          <button data-testid="me-menu-trigger" style={pos(42, 720, 40, 40)}>Avatar</button>
        </aside>
        <div data-sidebar-resize-handle="" style={pos(199, 28, 22, 735)} />
        <aside data-inner-sidebar-chat={chatId} style={pos(228, 125, 220, 460)}>
          <section data-inner-sidebar-section="agents" style={pos(238, 240, 200, 95)}>
            <button data-session-id={launch.sessionId} style={pos(244, 278, 184, 32)}>Agent 1</button>
          </section>
        </aside>
        <div style={pos(460, 240, 650, 480)}>
          <section data-agent-creation-layer={chatId}>
            <div data-testid="group-agent-creation-composer" style={pos(485, 620, 580, 130)}>Send</div>
          </section>
        </div>
      </div>
      <ProductTour userId="tour-fixture" steps={TOUR_STEPS} start={step} chatId={chatId}
        launch={step === 'interfaceSplit' ? launch : undefined} onDone={done} />
    </>)
    if (step === 'task') {
      await act(async () => setProductTourCreation(readProductTourTask(chatId)!, { sending: true }))
    }
    const bubble = page.getByTestId(`product-tour-step-${step}`)
    await expect.element(bubble).toBeVisible()
    const ring = () => {
      const { x,y,width,height } = document.querySelector('.product-tour-ring rect')!.getBoundingClientRect()
      return [x - 1, y - 1, width + 2, height + 2]
    }
    if (step === 'task') {
      await expect.poll(ring).toEqual([236, 238, 204, 99])
      expect(bubble.element().getBoundingClientRect().left).toBeGreaterThan(440)
      return
    }
    if (step === 'interfaceAvatar') {
      await expect.element(page.getByTestId('product-tour-skip')).not.toBeInTheDocument()
      await expect.element(page.getByRole('button', { name: '完成', exact: true })).toBeVisible()
      return
    }
    const expected = { interfaceChats: [42, 149, 156, 48], interfaceResize: [201, 26, 18, 739], interfaceSplit: [242, 276, 188, 36] }
    await expect.poll(ring).toEqual(expected[step])
    if (step === 'interfaceResize') {
      const edge = document.querySelector('[data-sidebar-resize-handle]')!
      expect(edge.getBoundingClientRect().width).toBe(22)
      expect(document.elementFromPoint(200, 410)).toBe(edge)
      expect(document.elementFromPoint(220, 410)).toBe(edge)
    }
  } finally {
    harness.cleanup()
  }
})
