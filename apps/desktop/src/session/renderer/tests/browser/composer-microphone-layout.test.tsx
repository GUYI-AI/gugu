import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { expectDesktopMicrophoneLower } from './composer-icon-ink'
import { ICON_BODIES, ICON_ATTRIBUTES } from '../../../../../../../packages/session-ui/src/icon-bodies'
import { ChatMessageComposer } from '@/components/chat/ChatMessageComposer'
import { SessionConversation } from '@/components/session-watch/SessionConversation'
import { emptyAgentWatchTimeline } from '@/components/session-watch/agent-watch-store'
import { i18n } from '@/i18n'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@/styles/tokens.css'
import '@renderer/index.css'

vi.mock('@renderer/features/settings/use-app-settings-key', async () => {
  const { fakeAppSettings } = await import('../../../../../../../tests/support/appSettingsDouble')
  return { useAppSettingsKey: () => fakeAppSettings({ chatView: 'double' }) }
})
vi.mock('@/components/chat/useConversationOptions', () => ({ useConversationOptions: () => ({
  props: { modelOptions: { test: { name: '测试模型' } }, selectedModel: 'test',
    permissionModeOptions: { full: { name: '完全访问' } }, selectedPermissionMode: 'full' },
  confirmation: null, steers: false,
}) }))

let harness: ReturnType<typeof createReactHarness>
afterEach(() => {
  harness?.cleanup()
  document.documentElement.removeAttribute('data-theme')
})

type LayoutMeasurement = {
  icon: Pick<DOMRect, 'width'>; attachIcon: Pick<DOMRect, 'width'>; mic: Pick<DOMRect, 'width' | 'height'>
  gaps: number[]; stroke: string | null; path: string | null | undefined; radius: string | null | undefined
  micColor: string; attachmentColor: string; horizontalGap: number; startGap: string; endGap: string
}

function expectMeasuredLayout(m: LayoutMeasurement, agent: boolean) {
  expect.soft(m.icon.width).toBe(18)
  expect.soft(m.icon.width).toBe(m.attachIcon.width)
  expect.soft(m.micColor).toBe(m.attachmentColor)
  expect.soft(m.stroke).toBe('1.5')
  expect.soft(m.path).toBe('M12 19v3m7-12v2a7 7 0 0 1-14 0v-2')
  expect.soft(m.radius).toBe('3')
  const gap = agent ? 2 : 8
  expect.soft(m.gaps).toEqual(agent ? [2, 2, 2, 2, 2] : [8, 8])
  expect.soft(m.startGap).toBe('2px')
  expect.soft(m.endGap).toBe(gap + 'px')
  expect.soft(m.horizontalGap).toBe(gap)
  expect.soft([m.mic.width, m.mic.height]).toEqual(agent ? [44, 44] : [32, 32])
}

// Actual room and agent-private-chat hosts, not a redrawn composer. Data/model names are test fixtures. The phone
// composer is one in every chat; its microphone is measured with the group's keys in phone-chat-action-slot.
it.each([
  { name: 'desktop-group', agent: false, group: true },
  { name: 'desktop-person-dm', agent: false },
  { name: 'desktop-agent', agent: true },
])('$name: keeps the microphone in the attachment family and aligned with Send', async ({ name, agent, group }) => {
  // Non-composer consumers (for example Settings permissions) retain their Solar microphone.
  expect(ICON_BODIES.Mic).toContain('M7 8a5 5 0 0 1 10 0v3a5 5 0 0 1-10 0z')
  expect(ICON_ATTRIBUTES.Mic).toBeUndefined()
  await page.viewport(1000, 600)
  await i18n.changeLanguage('zh-CN')
  document.documentElement.dataset.theme = 'light'
  harness = createReactHarness()
  harness.container.style.cssText = 'width:900px;height:500px;display:flex;flex-direction:column;background:var(--bg);padding:8px'
  await renderWithAppProviders(harness, agent ? <SessionConversation
    timeline={emptyAgentWatchTimeline()} deviceId="microphone-fixture-device" sessionId={`microphone-${name}`}
    agentName="测试智能体" harness="codex" nativeRecord sessionRuntime="acp" respondingItemId={null}
    onRespond={vi.fn()} onSend={vi.fn()} agentWorking={false}
    onStop={vi.fn()} stopping={false} onLoadOlder={vi.fn()}
  /> : <ChatMessageComposer chatId={`microphone-${name}`} currentUserId="user-1" isGroupChat={group} onSend={vi.fn(async () => {})} />, { contacts: {} })
  const query = <T extends Element = HTMLElement>(selector: string) => harness.container.querySelector<T>(selector)!
  await until('real composer and microphone mounted', () => !!query('[data-voice-microphone]') && !!query('[contenteditable]'))
  const editor = query<HTMLElement & { editor: { commands: { setContent: (html: string) => void } } }>('[contenteditable]')
  const mic = query('[data-voice-microphone]')
  const attach = query('[data-slot="composer"] button[aria-label="文件"]')
  const send = query('button[aria-label="发送消息"]')
  expect(attach).not.toBeNull()
  expect(send).not.toBeNull()
  editor.editor.commands.setContent('<p>第 1 行文字</p>')
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  const rect = (element: Element) => element.getBoundingClientRect()
  const icon = mic.querySelector('svg')!
  const gaps = ['start', 'end'].flatMap(side => {
    const buttons = [...query(`[data-slot="composer-actions-${side}"]`).querySelectorAll('button')]
      .map(rect).filter(box => box.width > 0 && box.height > 0).sort((a, b) => a.left - b.left)
    return buttons.slice(1).map((box, index) => box.left - buttons[index]!.right)
  })
  const measured = {
    gaps, stroke: icon.getAttribute('stroke-width'), path: icon.querySelector('path')?.getAttribute('d'),
    radius: icon.querySelector('rect')?.getAttribute('rx'),
    mic: rect(mic).toJSON(), icon: rect(icon).toJSON(), attachIcon: attach.querySelector('svg')!.getBoundingClientRect().toJSON(),
    micColor: getComputedStyle(mic).color, attachmentColor: getComputedStyle(attach).color,
    horizontalGap: rect(send).left - rect(mic).right,
    startGap: getComputedStyle(query('[data-slot="composer-actions-start"]')).gap,
    endGap: getComputedStyle(query('[data-slot="composer-actions-end"]')).gap,
  }
  if (import.meta.env.VITE_MICROPHONE_CAPTURE) {
    await page.screenshot({ element: query('[data-slot="composer"]'), path: `__screenshots__/microphone/${import.meta.env.VITE_MICROPHONE_CAPTURE}/${name}-1.png` })
  }
  const emoji = query('[data-testid="chat-composer-expressions"]')
  expect(emoji).not.toBeNull()
  // The inline toolbar uses display: contents. Capture the enclosing painted box.
  await expectDesktopMicrophoneLower(query('[data-slot="composer"]'), name, { paperclip: attach, emoji, mic })
  expectMeasuredLayout(measured, agent)
})
