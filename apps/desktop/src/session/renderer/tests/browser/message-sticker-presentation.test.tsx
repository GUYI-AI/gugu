import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { messageItemFromRow } from '@gugu/core/cloud/messageItem'
import { attachmentEnvelope } from '@gugu/core/shared/ui/attachmentModels'
import { openFrameDecoder } from '@/lib/stickers/stickerMotion'
import { createReactHarness, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/styles/tokens.css'
import '@renderer/index.css'

const starred = vi.hoisted(() => new Set<string>())
vi.mock('@/lib/messages/messageStar', async original => ({
  ...(await original<object>()), useMessageStarred: (msg?: { id: string }) => !!msg && starred.has(msg.id),
}))

const files = vi.hoisted(() => new Map<string, string>())
vi.mock('@gugu/core/cloud/config', async original => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }))
vi.mock('@/hooks/useAgentHarnessIdentity', () => ({ useAgentHarnessIdentity: () => 'codex' }))
vi.mock('@/lib/attachmentBytes', async original => ({
  ...(await original<object>()),
  useAttachmentObjectUrl: (_source: unknown, variant: string, _enabled: boolean, _metadata: unknown, id: string) =>
    ({ status: files.has(id) ? 'ready' : 'loading', objectUrl: files.get(id), variant, retry: () => undefined }),
}))

const { MessageBubble } = await import('@/components/chat/MessageBubble')
const staticImage = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII='
// Two 8×8 lossless red/blue frames at 140ms each, generated for the test; no real sticker art.
const motion = 'data:image/webp;base64,UklGRoQAAABXRUJQVlA4WAoAAAACAAAABwAABwAAQU5JTQYAAAD/////AABBTk1GKAAAAAAAAAAAAAcAAAcAAIwAAAJWUDhMDwAAAC8HwAEABxD9j/4HIqL/AQBBTk1GKAAAAAAAAAAAAAcAAAcAAIwAAABWUDhMDwAAAC8HwAEABxDR//4HIqL/AQA='
let harness: ReturnType<typeof createReactHarness>
afterEach(() => { harness?.cleanup(); files.clear(); starred.clear(); document.documentElement.removeAttribute('data-phone-root') })

function picture(id: string, is_sticker?: boolean, animated = false) {
  return messageItemFromRow({
    id, chat_id: 'room', sender_user_id: 'me', seq: 1, content_type: 'attachment',
    file_item_id: 'group-file-' + id, content: attachmentEnvelope(animated ? 'pigeon.webp' : 'pigeon.png', 140, animated ? 'image/webp' : 'image/png'),
    is_sticker, reply_to_message_id: 'previous', reply_to_content: 'The quoted message.',
    reply_to_sender_user_id: 'peer', created_at: '2026-12-10T01:30:00Z',
  }, 'me')!
}

const bubble = '[data-testid="message-bubble-action-target"]'
const image = '[data-testid="message-attachment-image"]'

it.each([
  { small: false, theme: 'light', animated: false },
  { small: true, theme: 'dark', animated: true },
] as const)('draws fixed-size sticker artwork but leaves ordinary photos and adjacent text intact ($theme)', async ({ small, theme, animated }) => {
  const width = small ? 390 : 1100
  await page.viewport(width, 800)
  harness = createReactHarness()
  harness.container.dataset.theme = theme
  harness.container.className = 'gugu-skin emlight'
  harness.container.style.cssText = 'position:fixed;top:60px;left:0;width:' + width + 'px'
  const marked = { ...picture('marked', true, animated), reactions: [{ emoji: '👍', count: 1, my_reaction: false }] }
  const onReaction = vi.fn(), onQuote = vi.fn(), onForward = vi.fn(), onDelete = vi.fn()
  const props = { isGroup: true, compactMobile: small, onReaction, onQuote, onForward, onDelete }
  files.set(marked.id, animated ? motion : staticImage)
  files.set('original', staticImage)

  await renderWithAppProviders(harness, <>
    <div id="marked"><MessageBubble msg={marked} showReadReceipt readReceiptRead={1} readReceiptTotal={2} {...props} /></div>
    <div id="original"><MessageBubble msg={picture('original')} {...props} /></div>
    <div id="next"><MessageBubble msg={message({ id: 'next', is_mine: true, content: 'Adjacent words must remain as a normal text message.' })} {...props} /></div>
  </>)
  await until('Chromium decodes both attachment images', () => [ ...harness.container.querySelectorAll<HTMLImageElement>(image) ].filter(img => img.complete && img.naturalWidth > 0).length === 2)
  const markedBubble = harness.container.querySelector<HTMLElement>('#marked ' + bubble)!
  const ordinary = harness.container.querySelector<HTMLElement>('#original ' + bubble)!
  const next = harness.container.querySelector<HTMLElement>('#next ' + bubble)!
  const imageEl = markedBubble.querySelector<HTMLImageElement>(image)!
  const rect = imageEl.getBoundingClientRect()
  expect([Math.round(rect.width), Math.round(rect.height)]).toEqual([104,104])
  expect(markedBubble.dataset.messageSticker).toBe('true')
  expect(markedBubble.hasAttribute('data-bubble-tail')).toBe(false)
  expect(getComputedStyle(markedBubble).backgroundColor).toBe('rgba(0, 0, 0, 0)')
  expect(getComputedStyle(ordinary).backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
  expect(getComputedStyle(next).backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
  expect(next.textContent).toContain('Adjacent words must remain')
  const time = markedBubble.querySelector<HTMLElement>('[data-message-time]')!
  expect(time.textContent?.trim()).toBeTruthy()
  expect(time.hasAttribute('data-inline')).toBe(false)
  expect(time.getBoundingClientRect().top).toBeGreaterThanOrEqual(rect.bottom)
  const quote = markedBubble.querySelector('[data-testid="message-reply-quote"]')!
  expect(markedBubble.querySelector('[data-testid="message-read-receipt"]')).toBeNull()
  const ring = harness.container.querySelector('#marked [data-testid="message-read-receipt"] svg')!
  expect(quote.getBoundingClientRect().bottom, 'the quote line sits above the sticker').toBeLessThanOrEqual(rect.top + 0.5)
  expect(ring.getBoundingClientRect().right, 'the read ring stays outside the bubble').toBeLessThanOrEqual(markedBubble.getBoundingClientRect().left + 0.5)
  const reaction = harness.container.querySelector<HTMLButtonElement>('#marked [data-message-reactions] button')!
  expect(reaction).not.toBeNull()
  reaction.click()
  expect(onReaction).toHaveBeenCalledWith('marked', '👍')
  imageEl.closest('button')!.focus()
  expect(document.activeElement).toBe(imageEl.closest('button'))
  if (!small) {
    await until('the focused sticker reveals its action rail', () => !!harness.container.querySelector('#marked [data-action="reply"]'))
    const reply = harness.container.querySelector<HTMLButtonElement>('#marked [data-action="reply"]')!
    reply.focus()
    await userEvent.keyboard('{Enter}')
    expect(onQuote).toHaveBeenCalledWith(marked)
  } else {
    // Read back the exact source displayed by the browser and decode its two frames, not a first-frame PNG stand-in.
    const decoder = await openFrameDecoder(await (await fetch(imageEl.currentSrc)).blob())
    try {
      expect(decoder.tracks.selectedTrack?.frameCount).toBe(2)
      const surface = new OffscreenCanvas(8, 8).getContext('2d')!
      const pixels = []
      for (const frameIndex of [0, 1]) {
        const { image: frame } = await decoder.decode({ frameIndex, completeFramesOnly: true })
        surface.drawImage(frame, 0, 0)
        pixels.push(Array.from(surface.getImageData(3, 3, 1, 1).data))
        frame.close()
      }
      expect(pixels).toEqual([[255, 0, 0, 255], [0, 0, 255, 255]])
    } finally { decoder.close() }
  }
})

it('keeps the sticker target and failed send controls while its bytes are not ready', async () => {
  await page.viewport(390, 800)
  harness = createReactHarness()
  harness.container.style.width = '390px'
  const msg = { ...picture('failed', true), local_send_state: 'failed' as const, local_send_error: 'fixture upload failed' }
  await renderWithAppProviders(harness, <MessageBubble msg={msg} compactMobile sendState="failed" onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}} />)
  await until('the failed sticker keeps a bounded placeholder', () => !!harness.container.querySelector('.chat-inline-image--pending'))
  const target = harness.container.querySelector<HTMLElement>(bubble)!
  expect(target.dataset.messageSticker).toBe('true')
  expect(Math.round(target.querySelector('.chat-inline-image--pending')!.getBoundingClientRect().height)).toBe(104)
  await page.getByTestId('message-send-failed').click()
  await expect.element(page.getByTestId('message-send-retry')).toBeVisible()
  await expect.element(page.getByTestId('message-send-discard')).toBeVisible()
})

it.each([1100, 390])('lays out a single emoji without a bubble and separates the footer at %ipx', async width => {
  await page.viewport(width, 800)
  harness = createReactHarness()
  harness.container.className = 'gugu-skin emlight'
  harness.container.style.width = `${width}px`
  const props = { compactMobile: width < 500, onReaction: vi.fn(), onQuote: vi.fn(), onForward: vi.fn(), onDelete: vi.fn() }
  const msg = message({ id: 'single-emoji', is_mine: true, content: '👨‍👩‍👦' })
  const render = (current: typeof msg) => renderWithAppProviders(harness, <MessageBubble msg={current} {...props} />)
  const target = () => harness.container.querySelector<HTMLElement>(bubble)!
  await render(msg)
  const large = target().querySelector<HTMLElement>('.gg-message-single-emoji')!
  const time = target().querySelector<HTMLElement>('[data-message-time]')!
  expect(getComputedStyle(target()).backgroundColor).toBe('rgba(0, 0, 0, 0)')
  expect(large.textContent).toBe(msg.content)
  expect(parseFloat(getComputedStyle(large).fontSize)).toBeGreaterThan(2 * parseFloat(getComputedStyle(target()).fontSize))
  expect(time.getBoundingClientRect().top).toBeGreaterThanOrEqual(large.getBoundingClientRect().bottom)
  await render({ ...msg, content: 'Ok 👨‍👩‍👦', edited_at: '2026-12-11T00:00:00Z' })
  expect(target().querySelector('.gg-message-single-emoji')).toBeNull()
  expect(getComputedStyle(target()).backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
})


it.each([1100, 390])('aligns sent emoji and sticker timestamps on the right while keeping the dev status slots at %ipx', async width => {
  await page.viewport(width, 800)
  harness = createReactHarness()
  harness.container.className = 'gugu-skin emlight'
  harness.container.style.width = `${width}px`
  const props = { compactMobile: width < 500, onReaction: vi.fn(), onQuote: vi.fn(), onForward: vi.fn(), onDelete: vi.fn() }
  const ownEmoji = message({ id: 'own-emoji', is_mine: true, content: '👨‍👩‍👦' })
  const ownSticker = { ...picture('own-sticker', true), reply_to_message_id: null }
  const incomingSticker = { ...picture('incoming-sticker', true), reply_to_message_id: null, is_mine: false, sender_user_id: 'peer' }
  files.set(ownSticker.id, staticImage)
  files.set(incomingSticker.id, staticImage)
  if (width < 500) harness.container.setAttribute('data-phone-shell', '')
  await renderWithAppProviders(harness, <>
    <div id="sent-fluent"><MessageBubble msg={message({ id: 'own-fluent', is_mine: true, content: '😀' })} {...props} /></div>
    <div id="sent-text"><MessageBubble msg={message({ id: 'own-text', is_mine: true, content: 'Good morning' })} {...props} /></div>
    <div id="sent-emoji"><MessageBubble msg={ownEmoji} sendState="sending" {...props} /></div>
    <div id="sent-sticker"><MessageBubble msg={ownSticker} showReadReceipt readReceiptRead={1} readReceiptTotal={2} {...props} /></div>
    <div id="received-emoji"><MessageBubble msg={{ ...ownEmoji, id: 'incoming-emoji', is_mine: false, sender_user_id: 'peer' }} {...props} /></div>
    <div id="received-sticker"><MessageBubble msg={incomingSticker} {...props} /></div>
  </>)
  await until('both sticker images decode', () => [...harness.container.querySelectorAll<HTMLImageElement>(image)]
    .filter(img => img.complete && img.naturalWidth > 0).length === 2)

  const geometry = (row: string) => {
    const target = harness.container.querySelector<HTMLElement>(`#${row} ${bubble}`)!
    expect(target.hasAttribute('data-message-bubbleless')).toBe(true)
    const time = target.querySelector<HTMLElement>(':scope > [data-message-time]:not([data-inline])')!
    const text = [...time.childNodes].find(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())!
    const range = document.createRange()
    range.selectNodeContents(text)
    return { bubble: target.getBoundingClientRect(), text: range.getBoundingClientRect() }
  }
  const emoji = geometry('sent-emoji')
  const sticker = geometry('sent-sticker')
  const emojiContent = harness.container.querySelector('#sent-emoji .gg-message-single-emoji')!
  const stickerContent = harness.container.querySelector('#sent-sticker ' + image)!
  const fluent = harness.container.querySelector('#sent-fluent [data-fluent-size="large"]')!
  await until('the standalone emoji is ready', () => !!fluent.querySelector('img[data-ready]'))
  expect(Math.abs(geometry('sent-fluent').text.right - fluent.getBoundingClientRect().right)).toBeLessThanOrEqual(1)
  const words = harness.container.querySelector<HTMLElement>('#sent-text ' + bubble)!
  const inline = words.querySelector('[data-message-time][data-inline]')!
  const contentRight = words.getBoundingClientRect().right - parseFloat(getComputedStyle(words).paddingRight)
  expect(Math.abs(inline.getBoundingClientRect().right - contentRight)).toBeLessThanOrEqual(1)
  expect(Math.abs(emoji.text.right - emojiContent.getBoundingClientRect().right)).toBeLessThanOrEqual(1)
  expect(Math.abs(sticker.text.right - stickerContent.getBoundingClientRect().right)).toBeLessThanOrEqual(1)
  for (const row of ['received-emoji', 'received-sticker']) {
    const received = geometry(row)
    expect(Math.abs(received.text.left - received.bubble.left)).toBeLessThan(1)
    // A single emoji on a phone is no wider than the time, so only the sticker leaves room beside it.
    if (row === 'received-sticker') expect(received.bubble.right - received.text.right).toBeGreaterThan(4)
  }

  const send = harness.container.querySelector('#sent-emoji [data-send-state="sending"]')!.getBoundingClientRect()
  const read = harness.container.querySelector('#sent-sticker [data-testid="message-read-receipt"] svg')!.getBoundingClientRect()
  expect(send.right).toBeLessThan(emoji.text.left)
  expect(read.right).toBeLessThan(sticker.text.left)
  const statusSlot = (id: string, selector: string) => {
    const status = harness.container.querySelector<HTMLElement>(id + ' ' + selector)!
    expect(status.closest(bubble)).toBeNull()
    const style = getComputedStyle(status.matches("svg") ? status.parentElement! : status)
    expect(style.position).toBe('absolute')
    expect(style.bottom).toBe(width < 500 ? '-6px' : '0px')
  }
  statusSlot('#sent-emoji', '[data-send-state="sending"]')
  statusSlot('#sent-sticker', '[data-testid="message-read-receipt"]')
})

it('keeps the star visible while the read receipt stays in the dev row slot', async () => {
  await page.viewport(1100, 800)
  harness = createReactHarness()
  harness.container.className = 'gugu-skin emlight'
  const sticker = { ...picture('starred-sticker', true), reply_to_message_id: null }
  files.set(sticker.id, staticImage)
  const render = () => renderWithAppProviders(harness, <MessageBubble msg={{ ...sticker }} showReadReceipt readReceiptRead={1} readReceiptTotal={2}
    onReaction={vi.fn()} onQuote={vi.fn()} onForward={vi.fn()} onDelete={vi.fn()} />)
  const ringSlot = () => {
    const ring = harness.container.querySelector<HTMLElement>('[data-testid="message-read-receipt"]')!
    expect(ring.closest(bubble)).toBeNull()
    return [ring.style.right, ring.style.bottom, ring.style.position]
  }
  await render()
  expect(ringSlot()).toEqual(['100%', '0px', 'absolute'])
  expect(harness.container.querySelector('[data-testid="message-star"]')).toBeNull()
  starred.add(sticker.id)
  await render()
  await expect.element(page.getByTestId('message-star')).toBeVisible()
  expect(ringSlot()).toEqual(['100%', '0px', 'absolute'])
})

// A time on a line of its own ends at its bubble's right on a phone and a desktop alike, mine or received: under a
// photo, a starred captioned photo and a file.
it.each([[390, true], [1100, false]])('at %ipx (phone: %s) a time on a line of its own ends at its bubble\'s right, mine or received', async (width, phone) => {
  await page.viewport(width, 800)
  // As in the app, <html> says phone (@@@phone-root); a desktop never sets it.
  document.documentElement.toggleAttribute('data-phone-root', phone)
  harness = createReactHarness()
  harness.container.className = 'gugu-skin emlight'
  harness.container.style.width = `${width}px`
  // Wide enough that a time at the left and one at the right are far apart (a fixture picture is a pixel).
  harness.container.style.setProperty('--gg-message-bubble-width', '240px')
  const props = { compactMobile: width < 500, onReaction: vi.fn(), onQuote: vi.fn(), onForward: vi.fn(), onDelete: vi.fn() }
  const kinds = {
    photo: ['pigeon.png', 'image/png', undefined],
    captioned: ['pigeon.png', 'image/png', 'A pigeon on the sill'],
    file: ['notes.pdf', 'application/pdf', undefined],
  } as const
  const rows = Object.entries(kinds).flatMap(([kind, [name, mime, caption]]) => [true, false].map(mine => {
    const id = `${mine ? 'sent' : 'received'}-${kind}`
    return messageItemFromRow({
      id, chat_id: 'room', sender_user_id: mine ? 'me' : 'peer', seq: 1, content_type: 'attachment',
      file_item_id: 'group-file-' + id, content: attachmentEnvelope(name, 140, mime, caption), created_at: '2026-12-10T01:30:00Z',
    }, 'me')!
  }))
  for (const row of rows) {
    if (row.id.endsWith('photo') || row.id.endsWith('captioned')) files.set(row.id, staticImage)
    if (row.id.endsWith('captioned')) starred.add(row.id)
  }
  await renderWithAppProviders(harness, <>{rows.map(row => <div key={row.id} id={row.id}><MessageBubble msg={row} {...props} /></div>)}</>)
  await until('the photos decode', () => [...harness.container.querySelectorAll<HTMLImageElement>(image)]
    .filter(img => img.complete && img.naturalWidth > 0).length === 4)
  for (const row of rows) {
    const target = harness.container.querySelector<HTMLElement>(`#${row.id} ${bubble}`)!
    expect(target.hasAttribute('data-message-bubbleless')).toBe(false)
    const time = target.querySelector<HTMLElement>(':scope > [data-message-time]:not([data-inline])')!
    const text = [...time.childNodes].find(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())!
    const range = document.createRange()
    range.selectNodeContents(text)
    const at = { bubble: target.getBoundingClientRect(), text: range.getBoundingClientRect(), slot: time.querySelector('.msg-star-slot')!.getBoundingClientRect() }
    expect(at.bubble.width - at.text.width - at.slot.width, `${row.id}: room to tell the two ends apart`).toBeGreaterThan(80)
    // The time ends at the bubble's right, inside its padding, and the star's slot stands before it. A phone hides an
    // empty star slot (no room kept for a star).
    if (at.slot.width) expect(at.slot.right, `${row.id}: the star stands before the time`).toBeLessThanOrEqual(at.text.left)
    const inset = at.bubble.right - at.text.right
    expect(inset, `${row.id}: the time ends at the right`).toBeGreaterThanOrEqual(0)
    expect(inset, `${row.id}: the time ends at the right`).toBeLessThan(20)
  }
})
