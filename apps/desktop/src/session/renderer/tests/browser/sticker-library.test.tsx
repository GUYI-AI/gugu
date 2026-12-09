import '@renderer/index.css'
import '@/styles/tokens.css'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import type { Session } from '@supabase/supabase-js'
import { CustomStickerShelf } from '@/components/chat/CustomStickerShelf'
import { ChatMessageComposer } from '@/components/chat/ChatMessageComposer'
import { LocalizationProvider } from '@/i18n'
import '@/i18n/registerMessagingCatalog'
import { publishRendererSession } from '@/lib/sessionPublication'
import { applyLocalePreference } from '@/i18n/runtime'
import { until } from '../../../../../../../tests/support/awaitCondition'

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('@/lib/supabase', async original => ({ ...await original<object>(), identityDb: {
  rpc: (op: string, args: Record<string, unknown>) => ({ abortSignal: (signal: AbortSignal) => rpc(op, args, signal) }),
  from: (table: string) => {
    if (table !== 'user_settings') throw Error('Unexpected isolated test table')
    const read = { select: () => read, eq: () => read, maybeSingle: async () => ({ data: null, error: null }) }
    return read
  },
} }))
vi.mock('@/lib/stickers/stickerWriteTransport', () => ({ stickerWriteDb: {
  rpc: (op: string, args: Record<string, unknown>) => ({ retry: () => ({ setHeader: () => ({ abortSignal: (signal: AbortSignal) => rpc(op, args, signal) }) }) }),
} }))

const { notices } = vi.hoisted(() => ({ notices: vi.fn() }))
vi.mock('@/lib/notices', async original => ({ ...await original<object>(), notify: notices }))

type Remote = { id: string; name: string; tags: string[]; collection_id: string | null; thumbnail_type: string
  thumbnail_b64: string; picture_b64: string; picture_type: string; favorite: boolean; revision: number; last_picked_at: string | null; added_at: string }

const reply = (data: unknown) => ({ data, error: null })
function fakeLibrary() {
  const items: Remote[] = []
  const receipts: { id: string; status: string }[] = []
  let dropAcknowledgement = false
  let releaseReads: (() => void) | undefined
  let readGate: Promise<void> | undefined
  rpc.mockReset().mockImplementation(async (name: string, args: Record<string, unknown>) => {
    switch (name) {
      case 'sticker_library_overview': return reply({ count: items.length, max_count: 240, bytes: 1000, max_bytes: 25165824,
        duplicates: 0, favorites: items.filter(x => x.favorite).length, recent: items.filter(x => x.last_picked_at).length, collections: [] })
      case 'list_my_sticker_page': {
        await readGate
        const matched = items.filter(row => args.p_view !== 'favorite' || row.favorite)
          .filter(row => args.p_view !== 'recent' || !!row.last_picked_at)
          .filter(row => [row.name, ...row.tags].join(' ').includes(String(args.p_query ?? '')))
        return reply({ items: matched, next: null })
      }
      case 'import_my_sticker_batch': {
        const input = args.p_items as Remote[]
        const output = input.map(row => {
          const exact = items.find(x => x.picture_b64 === row.picture_b64)
          if (exact) return { id: row.id, status: 'duplicate', existing_id: exact.id }
          items.push({ ...row, added_at: '2026-01-02T03:04:05.000Z', last_picked_at: null, favorite: false, revision: 1 })
          return { id: row.id, status: 'imported' }
        })
        receipts.push(...output)
        if (dropAcknowledgement) { dropAcknowledgement = false; return { data: null, error: { code: '', message: 'connection lost' } } }
        return reply(output)
      }
      case 'check_my_sticker_imports': return reply(receipts.filter(row => (args.p_ids as string[]).includes(row.id)))
      case 'read_my_sticker': return reply(items.find(row => row.id === args.p_id) ?? null)
      case 'mark_my_sticker_picked': {
        const row = items.find(row => row.id === args.p_id)
        if (row) row.last_picked_at = '2026-01-02T03:05:05.000Z'
        return reply(null)
      }
      case 'update_my_sticker': {
        const row = items.find(row => row.id === args.p_id)
        if (!row) return reply('missing')
        if (row.revision !== args.p_revision) return reply('conflict')
        Object.assign(row, { name: args.p_name, tags: args.p_tags, collection_id: args.p_collection, favorite: args.p_favorite, revision: row.revision + 1 })
        return reply('ok')
      }
      case 'remove_my_sticker': {
        const i = items.findIndex(row => row.id === args.p_id)
        if (i < 0) return reply('missing')
        if (items[i]!.revision !== args.p_revision) return reply('conflict')
        items.splice(i, 1)
        return reply('ok')
      }
      default: throw new Error('unsupported test path')
    }
  })
  return { items, loseNextAck: () => { dropAcknowledgement = true },
    holdReads: () => {
      readGate = new Promise<void>(resolve => { releaseReads = resolve })
      return () => { releaseReads?.(); readGate = undefined }
    } }

}

async function raster(name: string, color: string) {
  const canvas = new OffscreenCanvas(640, 320)
  const context = canvas.getContext('2d')!
  context.fillStyle = color
  context.fillRect(0, 0, canvas.width, canvas.height)
  return new File([await canvas.convertToBlob({ type: 'image/png' })], name, { type: 'image/png' })
}

async function mountLibrary() {
  applyLocalePreference('en-US', false)
  const root = document.body.appendChild(document.createElement('div'))
  const render = createRoot(root)
  const picked = vi.fn(async (_id: string, _signal: AbortSignal) => true)
  const session = { user: { id: 'test-sticker-library' }, access_token: 'fixture-only' } as Session
  publishRendererSession('SIGNED_IN', session)
  render.render(<CustomStickerShelf userId={session.user.id} query="" onPickSticker={picked} onSent={() => {}} />)
  await until('library can be imported into', () => !!root.querySelector('[data-library-card]'))
  return {
    root, picked,
    close: async () => {
      render.unmount()
      root.remove()
      publishRendererSession('SIGNED_OUT', null)
    },
    add: async (file: File) => {
      await page.getByRole('button', { name: 'Add sticker', exact: true }).click()
      // Only the OS file selection is mocked. The change event drives actual normalize/read/write.
      const transfer = new DataTransfer(); transfer.items.add(file)
      const input = root.querySelector<HTMLInputElement>('[data-testid="sticker-file-picker"]')!
      input.files = transfer.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
    },
  }
}

it('adds immediately using local text, keeps one-tap send, renames in place and restores a removed image', async () => {
  const remote = fakeLibrary(); notices.mockClear()
  const ocr = vi.fn(async (_bytes: Uint8Array) => 'Party cat')
  vi.stubGlobal('electronAPI', { ...window.electronAPI, recognizeStickerText: ocr })
  const fixture = await mountLibrary()
  try {
    await fixture.add(await raster('different-filename.png', '#147c22'))
    await until('uploaded from picker without confirmation', () => remote.items[0]?.name === 'Party cat')
    expect(ocr).toHaveBeenCalledOnce(); expect(ocr.mock.calls[0]?.[0].byteLength).toBeLessThanOrEqual(262144)
    expect(fixture.picked).not.toHaveBeenCalled()
    const card = page.getByRole('button', { name: 'Send Party cat' })
    await card.click()
    await until('one ordinary sticker send', () => fixture.picked.mock.calls.length === 1)
    expect(fixture.picked.mock.calls[0]![0]).toBe(remote.items[0]!.id)
    const menu = page.getByRole('menu', { name: 'Sticker options' })
    await card.click({ button: 'right' })
    const actions = menu.getByRole('menuitem').elements()
    expect(actions.map(x => x.textContent?.trim())).toEqual(['Rename', 'Move to front', 'Delete'])
    expect(actions.map(x => !!x.querySelector('svg'))).toEqual([true, true, true])
    await menu.getByRole('menuitem', { name: 'Rename' }).click()
    const editor = page.getByRole('textbox', { name: 'Rename' })
    await editor.fill('Office cat'); await userEvent.keyboard('{Enter}')
    await until('revisioned rename persisted', () => remote.items[0]?.name === 'Office cat')
    expect(page.getByRole('dialog').elements()).toHaveLength(0)
    const updated = page.getByRole('button', { name: 'Send Office cat' })
    const before = { ...remote.items[0]! }
    await updated.click({ button: 'right' }); await menu.getByRole('menuitem', { name: 'Delete' }).click()
    await until('one-step delete persisted', () => remote.items.length === 0)
    expect(page.getByRole('dialog').elements()).toHaveLength(0)
    const undo = notices.mock.calls.find(([notice]) => notice.title === 'Sticker deleted')?.[0].action
    expect(undo.label).toBe('Undo'); undo.onClick(); undo.onClick()
    await until('original rendition and name restored', () => remote.items.length === 1)
    expect(remote.items[0]).toMatchObject({ name: 'Office cat', picture_b64: before.picture_b64, thumbnail_b64: before.thumbnail_b64 })
    expect(remote.items[0]!.id).not.toBe(before.id)
    expect(fixture.picked).toHaveBeenCalledTimes(1)
  } finally { await fixture.close(); vi.unstubAllGlobals() }
})

it('reconciles a one-click import without resending and rejects invalid input', async () => {
  const remote = fakeLibrary(); notices.mockClear()
  const fixture = await mountLibrary()
  try {
    remote.loseNextAck()
    await fixture.add(await raster('Dog.png', 'navy'))
    await until('receipt shows completed import', () => notices.mock.calls.some(([notice]) => /Saved to stickers/.test(notice.title)))
    expect(rpc.mock.calls.filter(([op]) => op === 'import_my_sticker_batch')).toHaveLength(1)
    expect(rpc.mock.calls.filter(([op]) => op === 'check_my_sticker_imports')).toHaveLength(1)
    expect(remote.items[0]?.name).toBe('Dog')
    await fixture.add(new File(['not an image'], 'bad.png', { type: 'image/png' }))
    await until('reported validation failure', () => notices.mock.calls.some(([notice]) => /Unsupported or unreadable/.test(notice.title)))
    expect(remote.items).toHaveLength(1); expect(fixture.picked).not.toHaveBeenCalled()
  } finally { await fixture.close() }
})

it('moves a sticker to the front from the nested composer menu without sending it', async () => {
  await page.viewport(1600, 900)
  document.documentElement.removeAttribute('data-phone-shell')
  const remote = fakeLibrary()
  const fixture = await mountLibrary()
  try {
    await fixture.add(await raster('First.png', 'red'))
    await until('first sticker saved', () => !!fixture.root.querySelector('[aria-label="Send First"]'))
    await fixture.add(await raster('Second.png', 'blue'))
    await until('two stickers saved', () => remote.items.length === 2)
  } finally { await fixture.close() }

  const holder = document.body.appendChild(document.createElement('div')), root = createRoot(holder)
  holder.style.cssText = 'position:absolute;top:420px;width:720px'
  const userId = 'test-sticker-library', sendAttachments = vi.fn(async () => undefined)
  publishRendererSession('SIGNED_IN', { user: { id: userId }, access_token: 'fixture-only' } as Session)
  try {
    root.render(<LocalizationProvider><ChatMessageComposer chatId="library-nested" currentUserId={userId} personalStickerShelf
      onSend={async () => {}} onSendAttachments={sendAttachments} /></LocalizationProvider>)
    await page.getByTestId('chat-composer-expressions').click()
    const dialog = page.getByRole('dialog', { name: 'Emoji & stickers' })
    await dialog.getByRole('button', { name: 'Send Second' }).click({ button: 'right' })
    await page.getByRole('menu', { name: 'Sticker options' }).getByRole('menuitem', { name: 'Move to front' }).click()
    await until('both picker stays open and item moves first', () => dialog.elements().length > 0 &&
      document.querySelector('[data-sticker-window] [data-tile="1"]')?.getAttribute('aria-label') === 'Send Second')
    expect(remote.items.find(row => row.name === 'Second')?.last_picked_at).toBeTruthy()
    expect(sendAttachments).not.toHaveBeenCalled()
  } finally { root.unmount(); holder.remove(); publishRendererSession('SIGNED_OUT', null) }
})

it.each([392, 298])('keeps the measured grid stable from loading to 24 stickers at %i px', async width => {
  const remote = fakeLibrary()
  const release = remote.holdReads()
  const userId = 'test-sticker-layout-' + width
  const host = document.body.appendChild(document.createElement('div'))
  host.style.width = width + 'px'
  const root = createRoot(host)
  const time = '2026-01-02T03:04:05.000Z'
  // Valid tiny PNG fixture; each list item has its own logical id, but only visible thumbnails should decode.
  const bytes = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII='
  remote.items.push(...Array.from({ length: 24 }, (_, index) => ({
    id: crypto.randomUUID(), name: 'Fixture ' + index, tags: [], collection_id: null,
    thumbnail_type: 'image/png', thumbnail_b64: bytes, picture_type: 'image/png', picture_b64: bytes,
    favorite: false, revision: 1, last_picked_at: null, added_at: time,
  })))
  const draw = (query: string) => root.render(<CustomStickerShelf userId={userId} query={query}
    onPickSticker={async () => true} onSent={() => {}} />)
  const rects = (selector: string) => [...host.querySelectorAll(selector)].slice(0, 8).map(node => {
    const { x, y, width, height } = node.getBoundingClientRect()
    return [x, y, width, height]
  })
  try {
    publishRendererSession('SIGNED_IN', { user: { id: userId }, access_token: 'fixture-only' } as Session)
    draw('')
    await until('withheld reads display skeleton', () => host.querySelectorAll('[data-sticker-skeleton]').length === 16)
    const layout = rects('[data-sticker-loading]')
    const loading = rects('[data-sticker-skeleton]')
    const cols = loading.slice(0, 4)
    expect(new Set(cols.map(tile => tile[1])).size).toBe(1)
    expect(cols[0]![2]).toBeCloseTo(cols[0]![3]!, 1)
    expect(host.querySelector('[data-library-card]')).toBeNull()
    release()
    await until('real sticker cells visible and skeleton replaced', () => !!host.querySelector('[data-tile="7"]'))
    expect(host.querySelector('[data-sticker-loading]')).toBeNull()
    expect(rects('[data-sticker-window]')).toEqual(layout)
    const populated = rects('[data-tile]')
    expect(populated).toEqual(loading)
    expect(host.querySelectorAll('[data-tile]').length).toBeLessThan(25)

    draw('nonexistent')
    await until('search miss is announced in the viewport', () => host.querySelector('[data-sticker-window] [role="status"]')?.textContent === 'No matching stickers')
    expect(host.querySelector('[data-library-card]')).toBeNull()
    expect(rects('[data-sticker-window]')).toEqual(layout)
  } finally {
    release()
    root.unmount()
    host.remove()
    publishRendererSession('SIGNED_OUT', null)
  }
})

it('renders a true empty shelf as one square dashed Add tile, not a trailing empty caption', async () => {
  fakeLibrary()
  const fixture = await mountLibrary()
  try {
    const button = fixture.root.querySelector<HTMLElement>('[data-library-card]')!
    const port = fixture.root.querySelector('[data-sticker-window]')!
    const { width, height, top, left } = button.getBoundingClientRect()
    expect(width).toBeCloseTo(height, 1)
    expect(getComputedStyle(button).borderTopStyle).toBe('dashed')
    expect(fixture.root.querySelectorAll('[data-library-card]')).toHaveLength(1)
    expect(top).toBe(port.getBoundingClientRect().top)
    expect(left).toBe(port.getBoundingClientRect().left)
    const status = fixture.root.querySelector('[role="status"]')
    expect(status?.textContent).toBe('No stickers yet')
    expect(status?.classList.contains('sr-only')).toBe(true)
  } finally { await fixture.close() }
})
