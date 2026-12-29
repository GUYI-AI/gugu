import { afterEach, expect, it, vi } from 'vitest'
import { cdp, page, userEvent } from 'vitest/browser'
import { act, useState } from 'react'
import { flushSync } from 'react-dom'
import { fluentEmojiAsset, fluentEmojiCatalog } from '@gugu/session-chat-ui/fluent-emoji-assets'
import { FluentEmoji } from '@/components/chat/FluentEmoji'
import { MessageBody } from '@/components/chat/MessageBody'
import { MessageBubble } from '@/components/chat/MessageBubble'
import { ReactionBar } from '@/components/chat/ReactionBar'
import { Markdown } from '@/components/markdown/Markdown'
import { createReactHarness, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'

// The published files, read from the repository instead of the download site. Not vi.mock: it intercepts requests, which
// turns the browser's cache off, and then every remounted still loads again.
for (const { unicode } of fluentEmojiCatalog) {
  const asset = fluentEmojiAsset(unicode)!
  if (asset.animated) Object.assign(asset, { animated: '/packages/session-chat-ui/src/emoji/fluent-assets/animated/' + asset.animated.split('/').pop() })
}

type Cdp = { send(method: string, params: object): Promise<unknown> }
const motion = (value?: 'reduce' | 'no-preference') => (cdp() as unknown as Cdp).send('Emulation.setEmulatedMedia', {
  features: value ? [{ name: 'prefers-reduced-motion', value }] : [],
})
const receivedUrl = (unicode: string) => new URL(fluentEmojiAsset(unicode)!.animated!, document.baseURI).href
const received = (unicode: string) => performance.getEntriesByName(receivedUrl(unicode), 'resource')
let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(async () => {
  harness?.cleanup()
  harness = undefined
  document.getSelection()?.removeAllRanges()
  await motion()
})

function body(content: string, compact = false, streaming = false) {
  return <MessageBody message={message({ content, content_type: 'text' })}
    compact={compact} isGroup={false} streaming={streaming} time={null} senderName="" />
}

function selectText(element: Element) {
  const range = document.createRange()
  range.selectNodeContents(element)
  const selected = document.getSelection()!
  selected.removeAllRanges()
  selected.addRange(range)
  return selected.toString()
}

it('reacts using exact Unicode and semantic button state, with a still image and a native fallback', async () => {
  await page.viewport(760, 480)
  performance.clearResourceTimings()
  harness = createReactHarness()
  const onToggle = vi.fn()
  await renderWithAppProviders(harness, <ReactionBar isMine={false} onToggle={onToggle} reactions={[
    { emoji: '❤️', my_reaction: true, count: 2 },
    { emoji: '🧙', my_reaction: false, count: 1 },
  ]} />)
  const reaction = page.getByRole('button', { name: /^❤️\s*2$/ })
  await expect.element(reaction).toHaveAttribute('aria-pressed', 'true')
  await until('Fluent still decoded', () => !!harness!.container.querySelector('[data-fluent-still][data-ready]'))
  expect(harness.container.querySelector('[data-fluent-still]')?.getAttribute('aria-hidden')).toBe('true')
  expect(selectText(harness.container.querySelector('[data-fluent-unicode]')!)).toBe('❤️')
  await reaction.click()
  expect(onToggle).toHaveBeenCalledWith('❤️')
  await expect.element(page.getByRole('button', { name: /^🧙\s*1$/ })).toHaveAttribute('aria-pressed', 'false')
  expect(harness.container.querySelectorAll('[data-fluent-still]')).toHaveLength(1)
  expect(harness.container.querySelector('[data-fluent-playing]')).toBeNull()
  expect(received('❤️')).toHaveLength(0)
})

it.each([false, true])('plays the large standalone glyph only within the scroll viewport; compact=%s', async compact => {
  const glyph = compact ? '😍' : '🎉'
  await page.viewport(compact ? 390 : 760, 480)
  await motion('no-preference')
  performance.clearResourceTimings()
  harness = createReactHarness()
  await renderWithAppProviders(harness, <div style={{ height: 140, overflowY: 'auto' }} data-fluent-scroll>
    <div style={{ height: 340 }} />
    {body(glyph, compact)}
    <div style={{ height: 340 }} />
  </div>)
  const pane = harness.container.querySelector<HTMLElement>('[data-fluent-scroll]')!
  await until('offscreen still loaded', () => !!pane.querySelector('[data-fluent-still][data-ready]'))
  expect(pane.querySelector('[data-fluent-playing]')).toBeNull()
  expect(received(glyph)).toHaveLength(0)
  pane.scrollTop = 300
  await until('visible animated file decoded', () => !!pane.querySelector('[data-fluent-playing][data-ready]'))
  const icon = pane.querySelector('[data-fluent-size="large"]')!
  expect(icon.getBoundingClientRect().width).toBeGreaterThan(40)
  expect(icon.textContent).toBe(glyph)
  expect(selectText(icon.querySelector('[data-fluent-unicode]')!)).toBe(glyph)
  expect(getComputedStyle(icon.querySelector('[data-fluent-playing]')!).visibility).toBe('visible')
  expect(getComputedStyle(icon.querySelector('[data-fluent-still]')!).visibility).toBe('hidden')
  expect(received(glyph).length).toBeGreaterThan(0)
  pane.scrollTop = 0
  await until('scrolling away releases the animated image', () => !pane.querySelector('[data-fluent-playing]'))
  expect(getComputedStyle(icon.querySelector('[data-fluent-still]')!).visibility).toBe('visible')
  pane.scrollTop = 300
  await until('animation can run again when shown', () => !!pane.querySelector('[data-fluent-playing][data-ready]'))
  await motion('reduce')
  await until('system changes reduce motion while the page is mounted', () => !pane.querySelector('[data-fluent-playing]'))
  expect(pane.querySelector('[data-fluent-still][data-ready]')).not.toBeNull()
})

it('does not load animation on an initially reduced-motion page', async () => {
  await motion('reduce')
  const glyph = '🥹'
  performance.clearResourceTimings()
  harness = createReactHarness()
  await renderWithAppProviders(harness, body(glyph))
  await until('visible still ready with reduced motion', () => !!harness!.container.querySelector('[data-fluent-still][data-ready]'))
  expect(harness.container.querySelector('[data-fluent-playing]')).toBeNull()
  expect(received(glyph)).toHaveLength(0)
})

it.each([
  ['`😀`', '😀'], ['[😀](https://example.invalid/)', '😀'], ['😀\u200d😀', '😀\u200d😀'],
  ['🧙', '🧙'], ['❤', '❤'], ['👍🏿', '👍🏿'],
])('leaves %s to the existing system emoji / Markdown path', async (source, visible) => {
  harness = createReactHarness()
  await renderWithAppProviders(harness, body(source))
  await until('original Markdown text', () => harness!.container.textContent?.includes(visible) ?? false)
  expect(harness.container.querySelector('.gg-md')).not.toBeNull()
  expect(harness.container.querySelector('.gg-fluent-emoji')).toBeNull()
})

it('does not treat a single glyph in an in-flight streaming prefix as a settled message', async () => {
  harness = createReactHarness()
  await renderWithAppProviders(harness, body('😀', false, true))
  await until('streaming message text', () => !!harness!.container.querySelector('.gg-md'))
  expect(harness.container.querySelector('.gg-fluent-emoji')).toBeNull()
})

it('keeps the picker still while idle, plays on interaction intent, and releases without remounting the still', async () => {
  await motion('no-preference')
  const glyph = '🎂'
  performance.clearResourceTimings()
  harness = createReactHarness()
  const preview = (active: boolean) => <FluentEmoji unicode={glyph} preview={active} />
  await renderWithAppProviders(harness, preview(false))
  await until('picker still ready', () => !!harness!.container.querySelector('[data-fluent-still][data-ready]'))
  const still = harness.container.querySelector('[data-fluent-still]')
  expect(received(glyph)).toHaveLength(0)
  await renderWithAppProviders(harness, preview(true))
  await until('picker intent can load animation', () => !!harness!.container.querySelector('[data-fluent-playing][data-ready]'))
  await renderWithAppProviders(harness, preview(false))
  expect(harness.container.querySelector('[data-fluent-playing]')).toBeNull()
  expect(harness.container.querySelector('[data-fluent-still]')).toBe(still)
})

it.each([false, true])('keeps the actual message timestamp clear of the large emoji; compact=%s', async compact => {
  await page.viewport(compact ? 390 : 760, 540)
  await motion('reduce')
  harness = createReactHarness()
  await renderWithAppProviders(harness, <MessageBubble msg={message({ content: '😀', created_at: '2026-12-09T08:00:00Z' })}
    onReaction={vi.fn()} onQuote={vi.fn()} onForward={vi.fn()} onDelete={vi.fn()} compactMobile={compact} hideAvatar />)
  await until('real message bubble has its still image and timestamp', () =>
    !!harness!.container.querySelector('[data-fluent-still][data-ready]') && !!harness!.container.querySelector('[data-message-time]'))
  const icon = harness.container.querySelector('[data-fluent-size="large"]')!
  const timestamp = harness.container.querySelector('[data-message-time]')!
  expect(timestamp.hasAttribute('data-inline')).toBe(false)
  expect(timestamp.getBoundingClientRect().top).toBeGreaterThanOrEqual(icon.getBoundingClientRect().bottom)
})

const inlineStill = '.gg-fluent-emoji-inline > img[data-fluent-still]'

it.each([false, true])('renders mixed message glyphs as decorative stills, compact=%s', async compact => {
  await page.viewport(compact ? 390 : 760, 560)
  await motion('no-preference')
  performance.clearResourceTimings()
  const source = 'Hello 😀 **there ❤️** 🫣 & 👍🏿 🧙'
  const plain = 'Hello 😀 there ❤️ 🫣 & 👍🏿 🧙'
  harness = createReactHarness()
  await renderWithAppProviders(harness, body(source, compact))
  await until('the static glyphs are loaded and painted', () => harness!.container.querySelectorAll(inlineStill + '[data-ready]').length === 3)
  const row = harness.container.querySelector('.gg-md')!
  expect(row.textContent).toBe(plain)
  expect(selectText(row)).toBe(plain)
  for (const image of row.querySelectorAll(inlineStill)) {
    expect(image.getAttribute('alt')).toBe('')
    expect(image.getAttribute('aria-hidden')).toBe('true')
    expect(getComputedStyle(image).visibility).toBe('visible')
  }
  expect(row.querySelector('[data-fluent-playing]')).toBeNull()
  expect(received('😀')).toHaveLength(0)
})

it('does not decorate code, links, bare URLs, or text selectors inside chat prose', async () => {
  const source = '🙂 `😀` [❤️](https://example.invalid/hello/❤️) ftp://example.invalid/👍 ❤︎ 👍🏻 😀\u200d😀\n\n```text\n🎉\n```'
  harness = createReactHarness()
  await renderWithAppProviders(harness, body(source))
  await until('the normal prose glyph is visible', () => !!harness!.container.querySelector(inlineStill + '[data-ready]'))
  expect(harness.container.querySelectorAll(inlineStill)).toHaveLength(1)
  expect(harness.container.querySelector('code')?.textContent).toBe('😀')
  expect(harness.container.querySelector('a[href^="https:"]')?.textContent).toContain('❤️')
  expect(harness.container.querySelector('pre')?.textContent).toContain('🎉')
  expect(harness.container.querySelector('.gg-md')?.textContent).toContain('ftp://example.invalid/👍')
})

it('keeps a phone filename whole without decorating emoji inside a bare URL', async () => {
  await page.viewport(390, 560)
  const text = '🙂 config-old.toml ftp://example.invalid/👍'
  harness = createReactHarness()
  await renderWithAppProviders(harness, <Markdown trust="chat" content={text} message={message({ content: text })} wholeNames />)
  await until('ordinary chat emoji still painted', () => !!harness!.container.querySelector(inlineStill + '[data-ready]'))
  expect(harness.container.querySelectorAll(inlineStill)).toHaveLength(1)
  expect(harness.container.querySelector('.gg-md-nb')?.textContent).toBe('config-old.toml')
  expect(selectText(harness.container.querySelector('.gg-md')!)).toBe(text)
})

it('uses the still for standalone and picker entries that have no animation', async () => {
  const glyph = '🫣'
  await motion('no-preference')
  harness = createReactHarness()
  await renderWithAppProviders(harness, <>
    {body(glyph)}
    <FluentEmoji unicode={glyph} preview />
  </>)
  await until('both images decoded', () => harness!.container.querySelectorAll('[data-fluent-still][data-ready]').length === 2)
  expect(harness.container.querySelector('[data-fluent-size="large"]')?.textContent).toBe(glyph)
  expect(harness.container.querySelector('[data-fluent-playing]')).toBeNull()
})

function textGeometry(el: Element) {
  const origin = el.getBoundingClientRect()
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  const rects: number[][] = []
  while (walker.nextNode()) {
    const node = walker.currentNode
    const range = document.createRange()
    const text = node.textContent ?? ''
    for (const { segment, index } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) {
      range.setStart(node, index)
      range.setEnd(node, index + segment.length)
      const { x, y, width, height } = range.getBoundingClientRect()
      rects.push([x - origin.x, y - origin.y, width, height])
    }
  }
  return { height: origin.height, rects }
}

it.each([142, 271])('preserves Unicode line wrapping and row height at %spx', async width => {
  const source = 'one🙂 three ❤️ four 😀 eight 👏\nfive 🫣 six 👍🏿 seven ten everywhere'
  harness = createReactHarness()
  await renderWithAppProviders(harness, <div style={{ width }}>
    <Markdown trust="chat" hardBreaks content={source} />
    {body(source, true)}
  </div>)
  await until('the mixed message decoded the optional decorations', () => harness!.container.querySelectorAll(inlineStill + '[data-ready]').length === 5)
  const [control, candidate] = harness.container.querySelectorAll('.gg-md')
  expect(control).toBeDefined()
  expect(candidate).toBeDefined()
  expectSameLayout(control!, candidate!)
})

function expectSameLayout(control: Element, candidate: Element) {
  const expected = textGeometry(control)
  const actual = textGeometry(candidate)
  expect(actual.height).toBe(expected.height)
  // Splitting a text run can round glyph advances to another layout unit; assert exact
  // vertical positions, and bound the horizontal drift well below one physical pixel.
  expect(actual.rects.map(([, y, , height]) => [y, height])).toEqual(expected.rects.map(([, y, , height]) => [y, height]))
  for (const [index, [x, , advance]] of actual.rects.entries()) {
    const [wantedX, , wantedAdvance] = expected.rects[index]
    expect(Math.max(Math.abs(x - wantedX), Math.abs(advance - wantedAdvance))).toBeLessThan(0.125)
  }
}

it.each([
  'A B 中文✨advice 👏付款 success 👍',
  '打开 UTF-8 菜单 🙂复查中英，🎉欢迎！',
  '前缀🇨🇳 hello 👋世界🚀，继续',
])('keeps the same CJK/English wrap at the pixel boundary: %s', async source => {
  harness = createReactHarness()
  await renderWithAppProviders(harness, <div style={{ width: 540 }} data-wrap-fixture>
    <Markdown trust="chat" hardBreaks content={source} />
    {body(source, true)}
  </div>)
  await until('both surfaces and the stills are painted', () => !!harness!.container.querySelector(inlineStill + '[data-ready]'))
  const outer = harness.container.querySelector<HTMLElement>('[data-wrap-fixture]')!
  const [control, candidate] = outer.querySelectorAll('.gg-md')
  const words = document.createRange()
  words.selectNodeContents(control!.querySelector('p')!)
  const near = Math.ceil(words.getBoundingClientRect().width)
  const results = []
  for (const width of [near - 2, near - 1, near, near + 1, near + 2]) {
    outer.style.width = width + 'px'
    expectSameLayout(control!, candidate!)
    results.push(control!.getBoundingClientRect().height)
  }
  // A non-trivial control: the fixtures really cross a line-wrap boundary.
  expect(new Set(results).size).toBeGreaterThan(1)
})

type AXNode = { role?: { value?: string }; name?: { value?: string }; ignored?: boolean }
type FrameTree = { frame: { id: string; url: string }; childFrames?: FrameTree[] }

function findFrame(branch: FrameTree, url: string): string | undefined {
  if (branch.frame.url === url) return branch.frame.id
  for (const child of branch.childFrames ?? []) {
    const id = findFrame(child, url)
    if (id) return id
  }
}

it('preserves the original Unicode in the Chromium accessibility tree and plain clipboard', async () => {
  const source = '原文 😀 test 🫣 two words'
  harness = createReactHarness()
  await renderWithAppProviders(harness, body(source))
  await until('two stills are painted', () => harness!.container.querySelectorAll(inlineStill + '[data-ready]').length === 2)
  const chromium = cdp() as unknown as Cdp
  const { frameTree } = await chromium.send('Page.getFrameTree', {}) as { frameTree: FrameTree }
  const frameId = findFrame(frameTree, window.location.href)
  expect(frameId).toBeDefined()
  const tree = await chromium.send('Accessibility.getFullAXTree', { frameId }) as { nodes: AXNode[] }
  const spoken = tree.nodes.filter(node => !node.ignored && node.role?.value === 'StaticText').map(node => node.name?.value)
  expect(spoken).toContain('😀')
  expect(spoken).toContain('🫣')
  const row = harness.container.querySelector('.gg-md')!
  expect(selectText(row)).toBe(source)

  const { targetInfo } = await chromium.send('Target.getTargetInfo', {}) as { targetInfo: { browserContextId?: string } }
  const { browserContextId } = targetInfo
  expect(browserContextId).toBeDefined()
  await chromium.send('Browser.grantPermissions', {
    origin: window.location.origin, browserContextId, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'],
  })
  try {
    await page.getByText(/原文/).click()
    expect(selectText(row)).toBe(source)
    await userEvent.keyboard('{ControlOrMeta>}c{/ControlOrMeta}')
    expect(await navigator.clipboard.readText()).toBe(source)
    const items = await navigator.clipboard.read()
    expect(items.flatMap(item => item.types).some(type => type.startsWith('image/'))).toBe(false)
  } finally {
    await chromium.send('Browser.resetPermissions', { browserContextId })
  }
})

// CI 50124709429: a streamed chunk re-creates the images, and a still that had loaded once was marked ready on its new
// image before that image could draw, hiding the character over a blank. With no cache the new images load again: each
// frame shows every glyph, as its image once that image can draw, else as its character.
it('shows every glyph on every frame of a streaming reply when its stills must load again', async () => {
  await page.viewport(760, 480)
  harness = createReactHarness()
  const first = '一条回复 😀 with ❤️ and 👏'
  let append!: (next: string) => void
  function Stream() {
    const [content, setContent] = useState(first)
    append = setContent
    return body(content, false, true)
  }
  await renderWithAppProviders(harness, <Stream />)
  const container = harness.container
  await until('all three original images painted', () => container.querySelectorAll(inlineStill + '[data-ready]').length === 3)
  const chromium = cdp() as unknown as Cdp
  await chromium.send('Network.enable', {})
  await chromium.send('Network.setCacheDisabled', { cacheDisabled: true })
  const frames: { frame: number, blank: string[] }[] = []
  try {
    await new Promise<void>(resolve => {
      const sample = () => {
        const frame = frames.length
        if (frame % 3 === 1) act(() => flushSync(() => append(first + ' more'.repeat((frame + 2) / 3))))
        frames.push({ frame, blank: [...container.querySelectorAll<HTMLImageElement>(inlineStill)]
          .filter(image => getComputedStyle(image.nextElementSibling!).opacity === '0'
            && !(getComputedStyle(image).visibility === 'visible' && image.complete && image.naturalWidth > 0))
          .map(image => image.nextElementSibling!.textContent ?? '') })
        if (frame === 30) resolve()
        else requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    })
  } finally {
    await chromium.send('Network.setCacheDisabled', { cacheDisabled: false })
  }
  expect(frames.filter(frame => frame.blank.length > 0)).toEqual([])
})

it('decoration also reaches the visible plain-text excerpt reply, not the quoted author metadata', async () => {
  const reply = 'Here is a reply 👏 with a URL ftp://example.invalid/😀'
  harness = createReactHarness()
  await renderWithAppProviders(harness, body('> [Synthetic]: quoted beforehand 🌹\n\n' + reply))
  await until('the plain reply glyph was decorated', () => !!harness!.container.querySelector(inlineStill + '[data-ready]'))
  expect(harness.container.querySelectorAll(inlineStill)).toHaveLength(1)
  expect(harness.container.querySelector('.gg-fluent-emoji-inline')?.textContent).toBe('👏')
  expect(harness.container.textContent).toContain(reply)
})

it('keeps the three already-loaded stills visible on every frame of a streaming reply', async () => {
  await page.viewport(760, 480)
  harness = createReactHarness()
  const first = '一条回复 😀 with ❤️ and 👏'
  let append!: (next: string) => void
  function Stream() {
    const [content, setContent] = useState(first)
    append = setContent
    return body(content, false, true)
  }
  await renderWithAppProviders(harness, <Stream />)
  const container = harness.container
  await until('all three original images painted', () => container.querySelectorAll(inlineStill + '[data-ready]').length === 3)
  const state = (at: number, frame: number) => ({
    frame, at,
    glyphs: [...container.querySelectorAll<HTMLImageElement>(inlineStill)].map(image => ({
      unicode: image.nextElementSibling!.textContent,
      fallback: getComputedStyle(image.nextElementSibling!).opacity !== '0',
      visible: getComputedStyle(image).visibility === 'visible',
      decoded: image.complete && image.naturalWidth > 0,
    })),
  })
  const frames = [state(performance.now(), 0)]
  const startingImages = [...container.querySelectorAll(inlineStill)]
  let checkContent = true
  await new Promise<void>(resolve => {
    const sample = (at: number) => {
      const frame = frames.length
      // Write the actual chat body inside every third rendering opportunity, with two recovery observations between chunks.
      if (frame % 3 === 1) {
        const chunk = (frame + 2) / 3
        const suffix = ' more'.repeat(chunk)
        act(() => flushSync(() => append(first + suffix)))
        checkContent &&= (container.querySelector('.gg-md')?.textContent ?? '') === first + suffix
      }
      frames.push(state(at, frame))
      if (frame === 90) resolve()
      else requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  })
  expect(checkContent).toBe(true)
  expect(startingImages.every(image => !image.isConnected)).toBe(true)
  expect(frames.every(frame => frame.glyphs.map(glyph => glyph.unicode).join('') === '😀❤️👏')).toBe(true)
  // A glyph whose new image can draw shows that image and not its character; one whose image is still loading (its still
  // no longer cached) shows its character. Never neither, never both.
  const wrong = frames.filter(frame => frame.glyphs.some(glyph => glyph.decoded ? glyph.fallback || !glyph.visible : !glyph.fallback))
  expect(wrong.map(frame => frame.frame)).toEqual([])
  expect(frames.some(frame => frame.glyphs.every(glyph => glyph.decoded))).toBe(true)
})

it('does not add a decorative standalone emoji image to the real rich clipboard', async () => {
  const glyph = '🫣'
  await motion('reduce')
  harness = createReactHarness()
  await renderWithAppProviders(harness, body(glyph))
  const container = harness.container
  await until('standalone image visible', () => !!container.querySelector('[data-fluent-size="large"] img[data-ready]'))
  const icon = container.querySelector('[data-fluent-size="large"]')!
  await page.getByText(glyph, { exact: true }).click()
  const chromium = cdp() as unknown as Cdp
  const { targetInfo } = await chromium.send('Target.getTargetInfo', {}) as { targetInfo: { browserContextId?: string } }
  const { browserContextId } = targetInfo
  expect(browserContextId).toBeDefined()
  await chromium.send('Browser.grantPermissions', {
    origin: window.location.origin, browserContextId, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'],
  })
  try {
    expect(selectText(icon).trim()).toBe(glyph)
    await userEvent.keyboard('{ControlOrMeta>}c{/ControlOrMeta}')
    expect((await navigator.clipboard.readText()).trim()).toBe(glyph)
    const items = await navigator.clipboard.read()
    const htmlItem = items.find(item => item.types.includes('text/html'))
    expect(htmlItem).toBeDefined()
    const html = await (await htmlItem!.getType('text/html')).text()
    const parsed = new DOMParser().parseFromString(html, 'text/html')
    expect(parsed.body.textContent?.trim()).toBe(glyph)
    expect([...parsed.images].map(image => image.getAttribute('src'))).toEqual([])
  } finally {
    await chromium.send('Browser.resetPermissions', { browserContextId })
  }
})
