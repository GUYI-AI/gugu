import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { expectDesktopMicrophoneLower, expectPhoneMicrophoneLower } from './composer-icon-ink'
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
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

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
  document.documentElement.removeAttribute('data-phone-shell')
  document.documentElement.removeAttribute('data-theme')
})

function expectPhoneDraftActions(phone: boolean, container: HTMLElement, mic: HTMLElement, send: HTMLElement) {
  if (!phone) return
  const expression = container.querySelector('[data-testid="chat-composer-expressions"]')!
  expect(container.querySelector('[data-phone-attachment]')).toBeNull()
  const expressionBox = expression.getBoundingClientRect()
  expect(expressionBox.left).toBe(mic.getBoundingClientRect().right)
  expect(expressionBox.right).toBe(send.getBoundingClientRect().left)
}

type ComposerQuery = <T extends Element = HTMLElement>(selector: string) => T

type LayoutMeasurement = {
  icon: Pick<DOMRect, 'width'>; attachIcon: Pick<DOMRect, 'width'>; mic: Pick<DOMRect, 'width' | 'height'>
  lines: number; gaps: number[]; stroke: string | null; path: string | null | undefined; radius: string | null | undefined
  micColor: string; attachmentColor: string; micGlyphTranslate: string; alignment: number; horizontalGap: number
  startGap: string; endGap: string; scrollHeight: number; clientHeight: number
}

async function setComposerViewport(phone: boolean) {
  await page.viewport(phone ? 390 : 1000, phone ? 844 : 600)
  await i18n.changeLanguage('zh-CN')
  document.documentElement.dataset.theme = 'light'
  if (phone) document.documentElement.setAttribute('data-phone-shell', '')
}

async function captureDraftLayout(phone: boolean, name: string, lines: number, query: ComposerQuery, mic: Element) {
  if (import.meta.env.VITE_MICROPHONE_CAPTURE) {
    await page.screenshot({ element: query('[data-slot="composer"]'), path: `__screenshots__/microphone/${import.meta.env.VITE_MICROPHONE_CAPTURE}/${name}-${lines}.png` })
  }
  if (phone && (lines === 1 || lines === 4)) {
    await expectPhoneMicrophoneLower(query('[data-slot="composer"]'), `${name}-${lines}`, mic)
  }
}

async function expectDesktopActions(phone: boolean, agent: boolean, name: string, query: ComposerQuery, attach: Element, mic: Element) {
  if (!phone) {
    const emoji = query('[data-testid="chat-composer-expressions"]')
    expect(!!emoji).toBe(!agent)
    await expectDesktopMicrophoneLower(query('[data-slot="composer-toolbar"]'), name, { paperclip: attach, emoji, mic })
  }
}

function expectMeasuredLayout(m: LayoutMeasurement, phone: boolean, agent: boolean) {
  expect.soft(m.icon.width).toBe(18)
  expect.soft(m.icon.width).toBe(m.attachIcon.width)
  expect.soft(m.micColor).toBe(m.attachmentColor)
  expect.soft(m.stroke).toBe('1.5')
  expect.soft(m.path).toBe('M12 19v3m7-12v2a7 7 0 0 1-14 0v-2')
  expect.soft(m.radius).toBe('3')
  if (phone) {
    expect.soft(m.micGlyphTranslate).toBe('0px 1px')
    expect.soft(m.startGap).toBe('0px')
    expect.soft(m.endGap).toBe('0px')
    expect.soft(m.alignment, `${m.lines} lines`).toBe(0)
    expect.soft([m.mic.width, m.mic.height]).toEqual([44, 44])
    expect.soft(m.horizontalGap).toBe(40)
    if (m.lines === 12) expect.soft(m.scrollHeight).toBeGreaterThan(m.clientHeight)
  } else {
    expect.soft(m.gaps).toEqual(m.gaps.map(() => 2))
    expect.soft(m.startGap).toBe('2px')
    expect.soft(m.endGap).toBe('2px')
    expect.soft(m.horizontalGap).toBe(2)
    expect.soft([m.mic.width, m.mic.height]).toEqual(agent ? [44, 44] : [32, 32])
  }
}

// Actual room and agent-private-chat hosts, not a redrawn composer. Data/model names are test fixtures. A phone agent
// session has the group chat's input, measured with it in phone-chat-action-slot.
it.each([
  { name: 'desktop-group', phone: false, agent: false, group: true },
  { name: 'desktop-person-dm', phone: false, agent: false },
  { name: 'desktop-agent', phone: false, agent: true },
  { name: 'phone-chat', phone: true, agent: false },
])('$name: keeps the microphone in the attachment family and aligned with Send', async ({ name, phone, agent, group }) => {
  // Non-composer consumers (for example Settings permissions) retain their Solar microphone.
  expect(ICON_BODIES.Mic).toContain('M7 8a5 5 0 0 1 10 0v3a5 5 0 0 1-10 0z')
  expect(ICON_ATTRIBUTES.Mic).toBeUndefined()
  await setComposerViewport(phone)
  harness = createReactHarness()
  harness.container.style.cssText = `width:${phone ? 390 : 900}px;height:${phone ? 800 : 500}px;display:flex;flex-direction:column;background:var(--bg);padding:8px`
  await renderWithAppProviders(harness, agent ? <SessionConversation
    timeline={emptyAgentWatchTimeline()} deviceId="microphone-fixture-device" sessionId={`microphone-${name}`}
    agentName="测试智能体" harness="codex" nativeRecord sessionRuntime="acp" respondingItemId={null}
    onRespond={vi.fn()} onSend={vi.fn()} pendingSends={[]} sending={false} agentWorking={false}
    onStop={vi.fn()} stopping={false} onLoadOlder={vi.fn()}
  /> : <ChatMessageComposer chatId={`microphone-${name}`} currentUserId="user-1" isGroupChat={group} onSend={vi.fn(async () => {})} />, { contacts: {} })
  const query = <T extends Element = HTMLElement>(selector: string) => harness.container.querySelector<T>(selector)!
  await until('real composer and microphone mounted', () => !!query('[data-voice-microphone]') && !!query('[contenteditable]'))
  const editor = query<HTMLElement & { editor: { commands: { setContent: (html: string) => void } } }>('[contenteditable]')
  const mic = query('[data-voice-microphone]')
  const attach = query('[data-phone-attachment], [data-testid="chat-composer-attach-menu"], [data-slot="composer-actions-start"] button[aria-label="文件"]')
  const sendButton = () => query('button[aria-label="发送消息"]')
  const attachIcon = attach.querySelector('svg')!.getBoundingClientRect().toJSON()
  const attachmentColor = getComputedStyle(attach).color
  expect(attach).not.toBeNull()
  expect(!!sendButton()).toBe(!phone)
  const records = []
  for (const lines of phone ? [1, 2, 4, 12] : [1]) {
    editor.editor.commands.setContent(Array.from({ length: lines }, (_, n) => `<p>第 ${n + 1} 行文字</p>`).join(''))
    await until('draft laid out', () => !!query('[data-slot="composer"][data-phone-multiline]') === (phone && lines > 1))
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    const rect = (element: Element) => element.getBoundingClientRect()
    const icon = mic.querySelector('svg')!
    const send = sendButton()
    expectPhoneDraftActions(phone, harness.container, mic, send)
    const gaps = ['start', 'end'].flatMap(side => {
      const buttons = [...query(`[data-slot="composer-actions-${side}"]`).querySelectorAll('button')]
        .map(rect).filter(box => box.width > 0 && box.height > 0).sort((a, b) => a.left - b.left)
      return buttons.slice(1).map((box, index) => box.left - buttons[index]!.right)
    })
    const measured = {
      name, lines, gaps, stroke: icon.getAttribute('stroke-width'), path: icon.querySelector('path')?.getAttribute('d'),
      radius: icon.querySelector('rect')?.getAttribute('rx'),
      scrollHeight: query('[data-slot="composer-input"]').scrollHeight, clientHeight: query('[data-slot="composer-input"]').clientHeight,
      mic: rect(mic).toJSON(), send: rect(send).toJSON(), attachment: rect(attach).toJSON(),
      icon: rect(icon).toJSON(), attachIcon,
      micGlyphTranslate: getComputedStyle(icon).translate,
      micColor: getComputedStyle(mic).color, attachmentColor,
      alignment: rect(send).bottom - rect(mic).bottom, horizontalGap: rect(send).left - rect(mic).right,
      input: rect(query('[data-slot="composer-input"]')).toJSON(),
      startGap: getComputedStyle(query('[data-slot="composer-actions-start"]')).gap,
      endGap: getComputedStyle(query('[data-slot="composer-actions-end"]')).gap,
    }
    records.push(measured)
    await captureDraftLayout(phone, name, lines, query, mic)
  }
  await expectDesktopActions(phone, agent, name, query, attach, mic)
  // Collect every real render before asserting: a red baseline must still deliver the complete comparison set.
  records.forEach(m => expectMeasuredLayout(m, phone, agent))
})
