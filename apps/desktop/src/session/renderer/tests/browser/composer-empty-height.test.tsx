import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { ChatComposer, type PromptEditorRef } from '@gugu/session-ui/react/components'
import { getLocaleSnapshot, setLocalePreference } from '@/i18n'
import { Text } from '@gugu/session-ui/react/primitives'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import { ComposerTray } from '@renderer/features/sessions/composer-tray'
import { LOCAL_LIBRARY_HOST } from '@renderer/features/library/library-host'
import {
  sessionComposerFrameLiftClassName,
  sessionComposerTrayStyle,
  sessionComposerBox,
  sessionComposerCardClassName,
  sessionComposerEmptyHeightPx,
  sessionComposerTrayClassName,
} from '@renderer/features/sessions/session-composer-styles'
// 主题层与同目录 composer-narrow-pane-7052 同一套。
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@/styles/tokens.css'
import '@renderer/index.css'


/**
 * gugu-dev#181 核对 21:会话页、新建会话页的输入框和格子里的群框是同一个框 —— 一样高,文字、底排在同一个位置。
 * 群框读的是 `sessionComposerBox` / `sessionComposerEmptyHeightPx`,这里量真的会话输入框,两边谁改了谁就红 —— ❌ 两处各写一个数。
 */
let root: Root | null = null
let container: HTMLDivElement | null = null

beforeEach(async () => {
  await page.viewport(1200, 700)
  document.body.style.margin = '0'
  container = document.createElement('div')
  container.className = 'gugu-skin'
  container.style.width = '768px'
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  root?.unmount()
  container?.remove()
  root = null
  container = null
})

describe('the session composer\'s box', () => {
  it('keeps the context tray inset and borderless behind the rounded input card', async () => {
    root!.render(
      <SessionLocalizationProvider>
        <div data-testid="tray-composer">
          <ComposerTray projectPicker={<span>Project</span>} devicePicker={<span>Device</span>} host={LOCAL_LIBRARY_HOST}>
            <ChatComposer onSubmit={() => {}} />
          </ComposerTray>
        </div>
      </SessionLocalizationProvider>
    )
    const fixture = () => container!.querySelector<HTMLElement>('[data-testid="tray-composer"]')!
    const tray = () => fixture().getElementsByClassName(sessionComposerTrayClassName)[0] as HTMLElement
    const card = () => fixture().querySelector<HTMLElement>('[data-slot="composer-bar"]')!
    await until('context tray and input have layout', () => !!fixture() && !!card() && card().getBoundingClientRect().height > 0)
    const trayRect = tray().getBoundingClientRect()
    const cardRect = card().getBoundingClientRect()
    expect(trayRect.left - cardRect.left).toBe(13)
    expect(cardRect.right - trayRect.right).toBe(13)
    expect(trayRect.bottom - cardRect.top).toBe(10)
    const trayStyle = getComputedStyle(tray())
    for (const property of ['borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth'] as const) {
      expect(trayStyle[property], property).toBe('0px')
    }
    expect(trayStyle.backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
    expect(parseFloat(getComputedStyle(card()).borderTopLeftRadius)).toBeGreaterThan(0)
    expect(parseFloat(getComputedStyle(card()).borderTopRightRadius)).toBeGreaterThan(0)
    expect(container!.querySelector('[data-composer-stack]')).toBeNull()
  })

  it.each(['permission', 'notice', 'queue'] as const)('keeps the scheduled tray separate from the input when %s is present', async (kind) => {
    root!.render(
      <SessionLocalizationProvider>
        <div className={sessionComposerTrayClassName} style={sessionComposerTrayStyle}>Scheduled task</div>
        <ChatComposer
          className={sessionComposerFrameLiftClassName}
          permissionRequest={kind === 'permission' ? { requestId: 'tray-geometry', title: 'Read', options: [] } : undefined}
          onResolvePermission={() => {}}
          notice={kind === 'notice' ? { variant: 'info', message: 'Notice' } : undefined}
          queuedPrompts={kind === 'queue' ? [{ id: 'queued', text: 'Queued message', origin: 'manual' }] : []}
          onEditQueuedPrompt={() => {}}
          onDeleteQueuedPrompt={() => {}}
          onReorderQueuedPrompts={() => {}}
          onSendQueuedPromptNow={() => {}}
          onSubmit={() => {}}
        />
      </SessionLocalizationProvider>
    )
    const tray = () => container!.getElementsByClassName(sessionComposerTrayClassName)[0] as HTMLElement
    // A pending approval takes the input's place: the card is what sits under the tray then.
    const card = () => container!.querySelector<HTMLElement>(kind === 'permission' ? '[data-slot="composer-permission-request"]' : '[data-slot="composer-bar"]')!
    await until('scheduled tray and input have layout', () => !!card() && card().getBoundingClientRect().height > 0)
    expect(tray().getBoundingClientRect().left - card().getBoundingClientRect().left).toBe(13)
    expect(card().getBoundingClientRect().right - tray().getBoundingClientRect().right).toBe(13)
    expect(getComputedStyle(tray()).borderTopWidth).toBe('0px')
    expect(container!.querySelector('[data-slot="composer"]')!.contains(tray())).toBe(false)
    if (kind !== 'queue') {
      const band = container!.querySelector<HTMLElement>(`[data-slot="composer-${kind === 'permission' ? 'permission-request' : 'notice'}"]`)!
      expect(parseFloat(getComputedStyle(band).borderTopLeftRadius)).toBeGreaterThan(0)
      expect(getComputedStyle(band).borderTopWidth).toBe('1px')
    }
  })

  it.each([false, true])('grows from its desktop or approved phone minimum to its height cap (mobile=%s)', async (mobile) => {
    const minimum = mobile ? 56 : sessionComposerBox.editorMinHeightPx
    const maximum = mobile ? 128 : sessionComposerBox.editorMaxHeightPx
    const editorApiRef: { current: PromptEditorRef | null } = { current: null }
    root!.render(<SessionLocalizationProvider><ChatComposer mobile={mobile} editorApiRef={editorApiRef} onSubmit={() => {}} /></SessionLocalizationProvider>)
    const area = () => container!.querySelector<HTMLElement>('[data-slot="composer-input"]')!
    // Its height is the border box: the phone capsule insets its text with a border, not padding (it scrolls its own text).
    await until('editor at its minimum', () => !!editorApiRef.current && area()?.offsetHeight === minimum)
    editorApiRef.current!.setText('One\nTwo\nThree\nFour')
    await until('four lines grow the input', () => area().offsetHeight > minimum)
    expect(area().offsetHeight).toBeLessThan(sessionComposerBox.editorMaxHeightPx)
    expect(area().scrollHeight).toBe(area().clientHeight)
    editorApiRef.current!.setText(Array.from({ length: 12 }, (_, i) => `Line ${i + 1}`).join('\n'))
    await until('long text reaches the cap', () => area().offsetHeight === maximum)
    expect(area().scrollHeight).toBeGreaterThan(area().clientHeight)
    expect(getComputedStyle(area()).overflowY).toBe('auto')
    editorApiRef.current!.clear()
    await until('clearing shrinks to its minimum', () => area().offsetHeight === minimum)
  })

  it('is the box the group box in a block draws: its height, where the words start, where the bottom row sits', async () => {
    root!.render(
      <SessionLocalizationProvider>
        <ChatComposer
          permissionModeOptions={{ full: { name: '完全访问', destructive: true } }}
          selectedPermissionMode="full"
          onSubmit={() => {}}
          onStop={() => {}}
          onAttach={() => {}}
        />
      </SessionLocalizationProvider>
    )
    const card = () => document.querySelector<HTMLElement>('[data-slot="composer-bar"]')
    await until('输入框画出来', () => (card()?.getBoundingClientRect().height ?? 0) > 0)
    const box = card()!.getBoundingClientRect()
    const border = 1
    expect(Math.round(box.height)).toBe(sessionComposerEmptyHeightPx)

    const words = document.querySelector<HTMLElement>('[data-slot="composer-bar"] .ProseMirror')!.getBoundingClientRect()
    expect(Math.round(words.left - box.left - border)).toBe(sessionComposerBox.textInsetPx)
    expect(Math.round(box.right - border - words.right)).toBe(sessionComposerBox.textInsetPx)
    expect(Math.round(words.top - box.top - border)).toBe(sessionComposerBox.textTopPx)

    const controls = [...document.querySelectorAll<HTMLElement>('[data-slot="composer-toolbar"] button')]
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0)
      .sort((a, b) => a.left - b.left)
    const [first, second] = controls
    expect(Math.round(first.left - box.left - border)).toBe(sessionComposerBox.toolbarInsetPx)
    expect(Math.round(box.bottom - border - first.bottom)).toBe(sessionComposerBox.toolbarInsetPx)
    expect(Math.round(first.height)).toBe(sessionComposerBox.toolbarControlPx)
    expect(Math.round(second.left - first.right)).toBe(sessionComposerBox.toolbarGapPx)

    // 卡面:群框在格子里挂的那组类,画出来和真的会话框一样 —— 同一圈描边、同一个底、没有投影。
    // 两只框都静止着比:鼠标停在框外(上一个用例可能把它留在这里,`unhover` 停在 body 正中、可能正落在框上)、没有焦点、
    // 描边的过渡走完 —— 不然读到的是过渡中间的颜色。
    const probe = document.createElement('div')
    probe.className = sessionComposerCardClassName
    container!.appendChild(probe)
    const rest = document.createElement('div')
    rest.style.height = '24px'
    container!.appendChild(rest)
    await userEvent.hover(rest)
    ;(document.activeElement as HTMLElement | null)?.blur()
    const still = (el: HTMLElement) => !el.matches(':hover') && !el.matches(':focus-within') && el.getAnimations().length === 0
    await until('两只框都静止', () => still(card()!) && still(probe))
    const real = getComputedStyle(card()!)
    const drawn = getComputedStyle(probe)
    expect(drawn.borderTopWidth).toBe(real.borderTopWidth)
    expect(drawn.borderTopColor).toBe(real.borderTopColor)
    expect(drawn.backgroundColor).toBe(real.backgroundColor)
    expect(real.boxShadow).toBe('none')
    expect(drawn.boxShadow).toBe('none')
  })

  it.each([
    { width: 375, locale: 'zh-CN', agentName: undefined, placeholder: '或者告诉智能体该怎么做…', count: '1 / 2' },
    { width: 375, locale: 'en-US', agentName: 'Claude', placeholder: 'Or tell Claude what to do instead…', count: '1 of 2' },
    { width: 1100, locale: 'en-US', agentName: undefined, placeholder: 'Or tell the agent what to do instead…', count: '' },
    { width: 1100, locale: 'zh-CN', agentName: 'Claude', placeholder: '或者告诉 Claude 该怎么做…', count: '' },
  ] as const)('a pending request replaces input without answering; a note can only deny at $width, $locale', async ({ width, locale, agentName, placeholder, count }) => {
    const previous = getLocaleSnapshot().preference
    onTestFinished(() => { setLocalePreference(previous) })
    setLocalePreference(locale)
    await page.viewport(width, 520)
    container!.style.width = 'min(760px, calc(100% - 24px))'
    container!.style.margin = '80px auto'
    const answers: string[] = []
    const request = {
      requestId: 'edit-1',
      title: '允许修改文件?',
      description: 'README.md',
      options: [
        { kind: 'allow_once', optionId: 'yes', name: '允许一次' },
        { kind: 'reject_once', optionId: 'no', name: '拒绝' },
      ],
    }
    root!.render(
      <SessionLocalizationProvider>
        <Text tone="default" data-testid="normal-text">README.md</Text>
        <ChatComposer
          agentName={agentName}
          mobile={width === 375}
          permissionRequest={request}
          permissionQueueCount={2}
          onResolvePermission={(option, note) => { answers.push([option, note].join(':')) }}
          onSubmit={() => {}}
        />
      </SessionLocalizationProvider>
    )
    const bar = () => container!.querySelector<HTMLElement>('[data-slot="composer-bar"]')
    await until('permission and editor mount', () => !!bar() && !!container!.querySelector('[data-slot="composer-permission-request"]'))
    expect(answers).toEqual([])
    expect(bar()!.getBoundingClientRect().height).toBe(0)
    const note = container!.querySelector<HTMLTextAreaElement>('[data-slot="composer-permission-request"] textarea')!
    const card = container!.querySelector<HTMLElement>('[data-slot="composer-permission-request"]')!
    const title = [...card.querySelectorAll('span')].find(item => item.innerText === request.title)!
    expect(title.getBoundingClientRect().height).toBeGreaterThan(0)
    expect.soft(getComputedStyle(title).color).toBe(getComputedStyle(container!.querySelector('[data-testid="normal-text"]')!).color)
    expect.soft(note.placeholder).toBe(placeholder)
    expect(title.parentElement!.textContent).toBe(request.title + count)
    await userEvent.click(note)
    await userEvent.keyboard('Not now')
    expect(container!.querySelector('[data-option-kind^="allow"]')).toBeNull()
    expect(answers).toEqual([])
    await userEvent.keyboard('{Enter}')
    expect(answers).toEqual(['no:Not now'])
  })
})
