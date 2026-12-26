import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import type { ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { ChatStoreProvider, useDraftAttachmentsStore } from '@/store/chatContext'
import { chatStore } from '../../../../../../../tests/support/testHarness'
import { createPortal, flushSync } from 'react-dom'
import { expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import type { Session } from '@supabase/supabase-js'
import { CustomStickerShelf } from '@/components/chat/CustomStickerShelf'
import { ChatMessageComposer } from '@/components/chat/ChatMessageComposer'
import { LocalizationProvider } from '@/i18n'
import { TooltipProvider } from '@/components/ui/Tooltip'
import { SearchField } from '@/components/ui/SearchField'
import '@/i18n/registerMessagingCatalog'
import { publishRendererSession } from '@/lib/sessionPublication'
import { applyLocalePreference } from '@/i18n/runtime'
import { until, untilStable } from '../../../../../../../tests/support/awaitCondition'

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
  thumbnail_b64: string; picture_b64: string; description?: string; search_terms?: string[]; usage_scenarios?: string[]; image_text?: string; picture_type: string; favorite: boolean; revision: number; last_picked_at: string | null; added_at: string }

const reply = (data: unknown) => ({ data, error: null })
function fakeLibrary() {
  const items: Remote[] = []
  const receipts: { id: string; status: string }[] = []
  let dropAcknowledgement = false
  let releaseReads: (() => void) | undefined
  let readGate: Promise<void> | undefined
  let importGate: Promise<void> | undefined
  rpc.mockReset().mockImplementation(async (name: string, args: Record<string, unknown>) => {
    switch (name) {
      case 'sticker_library_overview': return reply({ count: items.length, max_count: 240, bytes: 1000, max_bytes: 25165824,
        duplicates: 0, favorites: items.filter(x => x.favorite).length, recent: items.filter(x => x.last_picked_at).length, collections: [] })
      case 'list_my_sticker_page': {
        await readGate
        const matched = items.filter(row => args.p_view !== 'favorite' || row.favorite)
          .filter(row => args.p_view !== 'recent' || !!row.last_picked_at)
          .filter(row => args.p_collection == null || args.p_collection === row.collection_id)
          .filter(row => [row.name, ...row.tags].join(' ').includes(String(args.p_query ?? '')))
        return reply({ items: matched.slice(0, 24), next: null })
      }
      case 'import_my_sticker_batch': {
        await importGate
        const input = args.p_items as Remote[]
        const output = input.map(row => {
          const exact = items.find(x => x.picture_b64 === row.picture_b64)
          if (exact) return { id: row.id, status: 'duplicate', existing_id: exact.id }
          if (items.length >= 240) return { id: row.id, status: 'full', existing_id: null }
          items.push({ ...row, added_at: '2026-01-02T03:04:05.000Z', last_picked_at: null, favorite: false, revision: 1 })
          return { id: row.id, status: 'imported' }
        })
        receipts.push(...output)
        if (dropAcknowledgement) { dropAcknowledgement = false; return { data: null, error: { code: '', message: 'connection lost' } } }
        return reply(output)
      }
      case 'check_my_sticker_imports': return reply(receipts.filter(row => (args.p_ids as string[]).includes(row.id)))
      case 'read_my_sticker': {
        const row = items.find(item => item.id === args.p_id)
        return reply(row ? { description: '', search_terms: [], usage_scenarios: [], image_text: '', ...row } : null)
      }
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
  return { items, holdImports: () => {
    let release!: () => void
    importGate = new Promise<void>(resolve => { release = resolve })
    return () => { release(); importGate = undefined }
  }, loseNextAck: () => { dropAcknowledgement = true },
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
    root, picked, unmount: () => render.render(null),
    close: async () => {
      render.unmount()
      root.remove()
      publishRendererSession('SIGNED_OUT', null)
    },
    add: async (file: File | File[]) => {
      await page.getByRole('button', { name: 'Add sticker', exact: true }).click()
      // Only the OS file selection is mocked. The change event drives actual normalize/read/write.
      const transfer = new DataTransfer(); (Array.isArray(file) ? file : [file]).forEach(file => transfer.items.add(file))
      const input = root.querySelector<HTMLInputElement>('[data-testid="sticker-file-picker"]')!
      input.files = transfer.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
    },
  }
}

// First in the file on purpose: only the first picker of a page can still be waiting for its code.
it('opens Favorites on its stickers the first time too: the composer reads the first page before the picker is opened', async () => {
  await page.viewport(1600, 900)
  document.documentElement.removeAttribute('data-phone-shell')
  const remote = fakeLibrary(), userId = 'test-sticker-first-open'
  remote.items.push(...stickerFixtures(3))
  const host = document.body.appendChild(document.createElement('div')), root = createRoot(host)
  host.style.cssText = 'position:absolute;top:420px;width:720px'
  applyLocalePreference('en-US', false)
  publishRendererSession('SIGNED_IN', { user: { id: userId }, access_token: 'fixture-only' } as Session)
  let release = () => {}
  const loading: boolean[] = []
  const watch = new MutationObserver(() => loading.push(!!document.querySelector('[data-sticker-loading], span[role="status"]')))
  try {
    root.render(<LocalizationProvider><TooltipProvider><ChatMessageComposer chatId="library-first-open" currentUserId={userId} personalStickerShelf
      onSend={async () => {}} onSendAttachments={async () => {}} /></TooltipProvider></LocalizationProvider>)
    await until('both lists are read with the picker still closed', () => rpc.mock.calls.filter(([op]) => op === 'list_my_sticker_page').length === 2)
    await Promise.all(rpc.mock.results.map(result => result.value))
    release = remote.holdReads()
    watch.observe(document.body, { childList: true, subtree: true })
    await page.getByTestId('chat-composer-expressions').click()
    const dialog = page.getByRole('dialog', { name: 'Emoji & stickers' })
    await dialog.getByRole('tab', { name: 'Favorites', exact: true }).click()
    await expect.element(dialog.getByRole('button', { name: 'Send Fixture 0' })).toBeVisible()
    expect(loading).not.toContain(true)
  } finally { watch.disconnect(); release(); root.unmount(); host.remove(); publishRendererSession('SIGNED_OUT', null) }
})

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
    const metadata = { description: 'An office cat', search_terms: ['cat', 'office'], usage_scenarios: ['Greet a colleague'], image_text: 'Hello' }
    Object.assign(remote.items[0]!, metadata)
    const before = { ...remote.items[0]! }
    await updated.click({ button: 'right' }); await menu.getByRole('menuitem', { name: 'Delete' }).click()
    await until('one-step delete persisted', () => remote.items.length === 0)
    expect(page.getByRole('dialog').elements()).toHaveLength(0)
    const toast = notices.mock.calls.find(([notice]) => notice.title === 'Sticker deleted')?.[0]
    expect(toast.duration).toBe(8000)
    const undo = toast.action
    expect(undo.label).toBe('Undo'); undo.onClick(); undo.onClick()
    await until('original rendition and name re-saved', () => remote.items.length === 1)
    expect(remote.items[0]).toMatchObject({ name: 'Office cat', picture_b64: before.picture_b64, thumbnail_b64: before.thumbnail_b64, ...metadata })
    expect(remote.items[0]!.id).not.toBe(before.id)
    const deletes = rpc.mock.calls.map(([operation]) => operation)
    expect(deletes.lastIndexOf('read_my_sticker')).toBeLessThan(deletes.lastIndexOf('remove_my_sticker'))
    expect(deletes.filter(operation => operation === 'import_my_sticker_batch')).toHaveLength(2)
    expect(fixture.picked).toHaveBeenCalledTimes(1)
  } finally { await fixture.close(); vi.unstubAllGlobals() }
})

it('reconciles a one-click import without resending and rejects invalid input', async () => {
  const remote = fakeLibrary(); notices.mockClear()
  const fixture = await mountLibrary()
  try {
    remote.loseNextAck()
    await fixture.add(await raster('Dog.png', 'navy'))
    await until('receipt shows completed import', () => notices.mock.calls.some(([notice]) => /Saved 1/.test(notice.title)))
    expect(rpc.mock.calls.filter(([op]) => op === 'import_my_sticker_batch')).toHaveLength(1)
    expect(rpc.mock.calls.filter(([op]) => op === 'check_my_sticker_imports')).toHaveLength(1)
    expect(remote.items[0]?.name).toBe('Dog')
    await fixture.add(new File(['not an image'], 'bad.png', { type: 'image/png' }))
    await until('reported validation failure', () => notices.mock.calls.some(([notice]) => /Unsupported or unreadable/.test(notice.title)))
    expect(remote.items).toHaveLength(1); expect(fixture.picked).not.toHaveBeenCalled()
  } finally { await fixture.close() }
})

it('opens emoji by default, switches by keyboard and searches all saved stickers without sending them', async () => {
  await page.viewport(1600, 900)
  document.documentElement.removeAttribute('data-phone-shell')
  const remote = fakeLibrary()
  const fixture = await mountLibrary()
  try {
    await fixture.add(await raster('First.png', 'red'))
    await until('first sticker saved', () => !!fixture.root.querySelector('[aria-label="Send First"]'))
    await fixture.add(await raster('Second.png', 'blue'))
    await until('two stickers saved', () => remote.items.length === 2)
    remote.items.find(row => row.name === 'Second')!.collection_id = '00000000-0000-4000-8000-000000000002'
  } finally { await fixture.close() }

  const holder = document.body.appendChild(document.createElement('div')), root = createRoot(holder)
  holder.style.cssText = 'position:absolute;top:420px;width:720px'
  const userId = 'test-sticker-library', sendAttachments = vi.fn(async () => undefined)
  const release = remote.holdReads()
  rpc.mockClear()
  publishRendererSession('SIGNED_IN', { user: { id: userId }, access_token: 'fixture-only' } as Session)
  try {
    root.render(<LocalizationProvider><TooltipProvider><ChatMessageComposer chatId="library-nested" currentUserId={userId} personalStickerShelf
      onSend={async () => {}} onSendAttachments={sendAttachments} /></TooltipProvider></LocalizationProvider>)
    await page.getByTestId('chat-composer-expressions').click()
    const dialog = page.getByRole('dialog', { name: 'Emoji & stickers' })
    const emoji = dialog.getByRole('tab', { name: 'Emoji', exact: true })
    const favorites = dialog.getByRole('tab', { name: 'Favorites', exact: true })
    await expect.element(emoji).toHaveAttribute('aria-selected', 'true')
    await expect.element(dialog.getByRole('heading', { name: 'All emoji' })).toBeVisible()
    expect(dialog.getByRole('heading', { name: 'Recently used' }).elements()).toHaveLength(0)
    expect(dialog.getByRole('searchbox').elements()).toHaveLength(0)
    const searchField = dialog.getByRole('searchbox', { name: 'Search stickers' })
    const pigeon = dialog.getByRole('tab', { name: 'Gugu stickers', exact: true })
    expect(dialog.getByRole('tab').elements().map(tab => tab.getAttribute('aria-label'))).toEqual(['Emoji', 'Favorites', 'Gugu stickers'])
    // Read while Emoji is still open, so Favorites opens drawn.
    await until('the first page is on its way', () => rpc.mock.calls.filter(([op]) => op === 'list_my_sticker_page').length === 2)

    const emojiButton = emoji.element() as HTMLButtonElement
    emojiButton.focus()
    await userEvent.keyboard('{End}')
    await expect.element(pigeon).toHaveFocus()
    await expect.element(emoji).toHaveAttribute('aria-selected', 'true')
    await userEvent.keyboard('{Home}')
    await expect.element(emoji).toHaveFocus()
    await userEvent.keyboard('{ArrowRight}{Enter}')
    await expect.element(favorites).toHaveAttribute('aria-selected', 'true')
    await expect.element(searchField).toBeVisible()
    const firstTile = (selector: string) => dialog.element().querySelector(selector)!.getBoundingClientRect().toJSON()
    await until('Favorites keeps the search visible while loading', () => !!dialog.element().querySelector('[data-sticker-skeleton]'))
    await untilStable('the panel finished opening', () => firstTile('[data-sticker-skeleton]').x)
    const pendingTile = firstTile('[data-sticker-skeleton]')
    release()
    await expect.element(dialog.getByRole('button', { name: 'Send First' })).toBeVisible()
    await expect.element(dialog.getByRole('button', { name: 'Send Second' })).toBeVisible()
    expect(firstTile('[data-tile]')).toEqual(pendingTile)
    const visibleSearch = searchField.element().closest('[data-slot="search-field"]')!.getBoundingClientRect()
    const visibleGrid = dialog.element().querySelector('.gg-sticker-grid-window')!.getBoundingClientRect()
    expect(visibleGrid.left).toBe(visibleSearch.left)
    expect(visibleGrid.right).toBe(visibleSearch.right)
    expect(visibleGrid.top - visibleSearch.bottom).toBe(8)

    await searchField.fill('Second')
    await until('search still lists grouped items through the unfiltered collection query', () =>
      rpc.mock.calls.some(([op, args]) => op === 'list_my_sticker_page' && args.p_view === 'all' &&
        args.p_collection === null && args.p_query === 'Second') &&
      dialog.getByRole('button', { name: 'Send Second' }).elements().length === 1 &&
      dialog.getByRole('button', { name: 'Send First' }).elements().length === 0)
    const favoriteButton = favorites.element() as HTMLButtonElement
    favoriteButton.focus()
    await userEvent.keyboard('{ArrowLeft}{Enter}')
    await expect.element(emoji).toHaveAttribute('aria-selected', 'true')
    expect(dialog.getByRole('searchbox').elements()).toHaveLength(0)
    await userEvent.keyboard('{ArrowRight}{Enter}')
    await expect.element(searchField).toBeVisible()
    await expect.element(searchField).toHaveValue('')
    await userEvent.hover(favorites)
    await expect.element(page.getByText('Favorites', { exact: true })).toBeVisible()
    await dialog.getByRole('button', { name: 'Send Second' }).click({ button: 'right' })
    await page.getByRole('menu', { name: 'Sticker options' }).getByRole('menuitem', { name: 'Move to front' }).click()
    await until('both picker stays open and item moves first', () => dialog.elements().length > 0 &&
      document.querySelector('[data-sticker-window] [data-tile="1"]')?.getAttribute('aria-label') === 'Send Second')
    expect(remote.items.find(row => row.name === 'Second')?.last_picked_at).toBeTruthy()
    expect(sendAttachments).not.toHaveBeenCalled()
  } finally { release(); root.unmount(); holder.remove(); publishRendererSession('SIGNED_OUT', null) }
}, 15_000)

function stickerFixtures(count: number): Remote[] {
  const time = '2026-01-02T03:04:05.000Z'
  // Valid tiny PNG fixture; each list item has its own logical id, but only visible thumbnails should decode.
  const bytes = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII='
  return Array.from({ length: count }, (_, index) => ({
    id: crypto.randomUUID(), name: 'Fixture ' + index, tags: [], collection_id: null,
    thumbnail_type: 'image/png', thumbnail_b64: bytes, picture_type: 'image/png', picture_b64: bytes,
    favorite: false, revision: 1, last_picked_at: null, added_at: time,
  }))
}

// 239px and 191px fit an extra column only if the classic scrollbar track is ignored.
it.each([[392, 5], [298, 5], [239, 4], [191, 3]])('keeps the measured %i px grid aligned through loading with %i columns', async (width, columns) => {
  await page.viewport(1200, 520)
  const remote = fakeLibrary()
  const release = remote.holdReads()
  const userId = 'test-sticker-layout-' + width
  const host = document.body.appendChild(document.createElement('div'))
  host.style.width = width + 'px'
  const root = createRoot(host)
  remote.items.push(...stickerFixtures(24))
  const draw = (query: string) => root.render(<>
    <div className="gg-sticker-search"><SearchField value={query} aria-label="Search stickers" readOnly /></div>
    <CustomStickerShelf userId={userId} query={query} onPickSticker={async () => true} onSent={() => {}} />
  </>)
  const rects = (selector: string) => [...host.querySelectorAll(selector)].slice(0, 8).map(node => {
    const { x, y, width, height } = node.getBoundingClientRect()
    return [x, y, width, height]
  })
  try {
    publishRendererSession('SIGNED_IN', { user: { id: userId }, access_token: 'fixture-only' } as Session)
    draw('')
    await until('withheld reads display skeleton', () => host.querySelectorAll('[data-sticker-skeleton]').length >= columns * 2)
    const layout = rects('[data-sticker-loading]')
    const loading = rects('[data-sticker-skeleton]')
    const search = host.querySelector('[data-slot="search-field"]')!.getBoundingClientRect()
    const loadingViewport = host.querySelector<HTMLElement>('[data-sticker-loading]')!
    expect(loadingViewport.getBoundingClientRect().width).toBe(width)
    const gutter = loadingViewport.offsetWidth - loadingViewport.clientWidth
    expect(gutter).toBeGreaterThan(0) // Chromium's classic track actually occupies layout in this case.
    const cols = loading.slice(0, columns)
    expect(new Set(cols.map(tile => tile[1])).size).toBe(1)
    expect(cols[0]![2]).toBeCloseTo(cols[0]![3]!, 1)
    expect(cols[0]![0]).toBe(search.left)
    expect(Math.abs(cols.at(-1)![0]! + cols.at(-1)![2]! - search.right)).toBeLessThanOrEqual(0.03125)
    expect(loading[columns]![1]).toBeGreaterThan(cols[0]![1]!)
    expect(cols[0]![2]).toBeGreaterThanOrEqual(44)
    expect(cols[0]![1]! - search.bottom).toBe(8)
    expect(host.querySelector('[data-library-card]')).toBeNull()
    release()
    await until('real sticker cells visible and skeleton replaced', () => !!host.querySelector('[data-tile="7"]'))
    expect(host.querySelector('[data-sticker-loading]')).toBeNull()
    expect(rects('[data-sticker-window]')).toEqual(layout)
    const populated = rects('[data-tile]')
    expect(populated).toEqual(loading)
    expect(host.querySelectorAll('[data-tile]').length).toBeLessThan(25)
    const long = host.querySelector<HTMLElement>('[data-sticker-window]')!
    expect(long.scrollHeight).toBeGreaterThan(long.clientHeight)
    expect(long.offsetWidth - long.clientWidth).toBe(gutter)
    const tile = host.querySelector<HTMLElement>('[data-tile="' + (columns - 1) + '"]')!
    const last = tile.getBoundingClientRect()
    expect(document.elementFromPoint(last.right - 1, last.top + last.height / 2)?.closest('[data-tile]')).toBe(tile)
    host.querySelector<HTMLButtonElement>('[data-tile="0"]')!.focus()
    await userEvent.keyboard('{ArrowDown}')
    expect((document.activeElement as HTMLElement | null)?.dataset.tile).toBe(String(columns))
    await userEvent.keyboard('{Home}')
    expect((document.activeElement as HTMLElement | null)?.dataset.tile).toBe('0')
    long.scrollBy({ top: 190 })
    await until('classic scrollbar can scroll the real gallery', () => long.scrollTop > 0)
    expect(host.querySelector('.gg-sticker-grid-window')!.getBoundingClientRect().right).toBe(search.right)

    draw('Fixture 0')
    await until('single matching item fits without overflow', () => {
      const viewport = host.querySelector<HTMLElement>('[data-sticker-window]')
      return !!viewport?.querySelector('[aria-label="Send Fixture 0"]') && viewport.clientHeight === viewport.scrollHeight
    })
    const short = host.querySelector<HTMLElement>('[data-sticker-window]')!
    expect(short.offsetWidth - short.clientWidth).toBe(gutter)
    expect(host.querySelector('.gg-sticker-grid-window')!.getBoundingClientRect().right).toBe(search.right)
    expect(rects('[data-tile]')[0]).toEqual(loading[0])
    if (width === 392) {
      draw('')
      // Resize after mounting, so the same observer updates virtual rows and keyboard geometry.
      await until('restored 5-column grid', () => !!host.querySelector('[data-tile="7"]'))
      host.style.width = '235px'
      await until('both grid and virtual rows reflow to 4 columns', () => {
        const cells = rects('[data-tile]')
        const rowPitch = cells[4]![1]! - cells[0]![1]!
        const extent = host.querySelector('.gg-sticker-grid-extent')!.getBoundingClientRect().height
        return rowPitch > 0 && Math.abs(extent - (rowPitch * 7 - 4)) < 0.25
      })
      const add = host.querySelector<HTMLButtonElement>('[data-tile="0"]')!
      add.focus()
      await userEvent.keyboard('{ArrowDown}')
      expect((document.activeElement as HTMLElement | null)?.dataset.tile).toBe('4')
      host.style.width = width + 'px'
      await until('grid expands to 5 columns again', () => rects('[data-tile]')[4]![1] === rects('[data-tile]')[0]![1])
    }

    draw('nonexistent')
    await until('search miss is announced in the viewport', () => host.querySelector('[data-sticker-window] [role="status"]')?.textContent === 'No matching stickers')
    expect(host.querySelector('[data-library-card]')).toBeNull()
    expect(rects('[data-sticker-window]')).toEqual(layout)
  } finally {
    release()
    root.unmount()
    host.remove()
    publishRendererSession('SIGNED_OUT', null)
    await page.viewport(1600, 900)
  }
})

it('renders a true empty shelf as one square filled Add tile, not a trailing empty caption', async () => {
  fakeLibrary()
  const fixture = await mountLibrary()
  try {
    const button = fixture.root.querySelector<HTMLElement>('[data-library-card]')!
    const port = fixture.root.querySelector('[data-sticker-window]')!
    const { width, height, top, left } = button.getBoundingClientRect()
    expect(width).toBeCloseTo(height, 1)
    expect(getComputedStyle(button).backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
    expect(fixture.root.querySelectorAll('[data-library-card]')).toHaveLength(1)
    expect(top).toBe(port.getBoundingClientRect().top)
    expect(left).toBe(port.getBoundingClientRect().left)
    expect(fixture.root.querySelector('[role="status"]')).toBeNull()
    expect(button.getAttribute('aria-label')).toBe('Add sticker')
  } finally { await fixture.close() }
})

it.each([[348, true], [350, false], [320, true]] as const)('fits the dark favorites picker into a %i px composer (phone shell marker: %s)', async (width, phoneShellMarker) => {
  await page.viewport(width, 790)
  document.documentElement.toggleAttribute('data-phone-shell', phoneShellMarker)
  const remote = fakeLibrary()
  remote.items.push(...stickerFixtures(7))
  const theme = document.documentElement.dataset.theme
  document.documentElement.dataset.theme = 'dark'
  const holder = document.body.appendChild(document.createElement('div')), root = createRoot(holder)
  holder.style.cssText = 'position:absolute;top:550px;width:100%'
  const userId = 'test-sticker-footer-narrow-' + width
  const send = vi.fn<(files: File[]) => Promise<void>>(async () => {})
  publishRendererSession('SIGNED_IN', { user: { id: userId }, access_token: 'fixture-only' } as Session)
  try {
    root.render(<LocalizationProvider><TooltipProvider><ChatMessageComposer chatId="library-narrow" currentUserId={userId}
      personalStickerShelf onSend={async () => {}} onSendAttachments={send} /></TooltipProvider></LocalizationProvider>)
    const trigger = page.getByTestId('chat-composer-expressions')
    await trigger.click()
    // Both are narrow web viewports, so the picker is in-flow even without the shell marker.
    const picker = page.getByRole('region', { name: 'Emoji & stickers', exact: true })
    await expect.element(picker).toBeVisible()
    await expect.element(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(page.getByRole('dialog', { name: 'Emoji & stickers', exact: true }).elements()).toHaveLength(0)
    const footer = picker.element().querySelector('[data-expression-footer]')!
    const buttons = [...footer.querySelectorAll('button')]
    expect(buttons.map(button => button.getAttribute('aria-label'))).toEqual(['Emoji', 'Favorites', 'Gugu stickers'])
    expect(buttons.map(button => button.querySelectorAll('svg, img').length)).toEqual([1, 1, 1])
    const { left, right } = picker.element().getBoundingClientRect()
    expect(left).toBeGreaterThanOrEqual(0)
    expect(right).toBeLessThanOrEqual(width)
    expect(holder.querySelector('[data-phone-chat-draft]')).not.toBeNull()
    expect(footer.closest('[data-phone-flow-expression-tabs]')).not.toBeNull()
    // Signed in-flow tabs are 40×32. The full-shell test also checks the 49px footer.
    expect(buttons.map(button => button.getBoundingClientRect().width)).toEqual([40, 40, 40])
    expect(buttons.map(button => button.getBoundingClientRect().height)).toEqual([32, 32, 32])
    await expect.poll(() => getComputedStyle(buttons[0]!).backgroundColor).not.toBe(getComputedStyle(buttons[1]!).backgroundColor)
    await picker.getByRole('tab', { name: 'Favorites' }).click()
    await expect.element(picker.getByRole('button', { name: 'Send Fixture 4' })).toBeVisible()
    const search = picker.getByRole('searchbox', { name: 'Search stickers' }).element()
      .closest('[data-slot="search-field"]')!.getBoundingClientRect()
    const cells = [...picker.element().querySelectorAll('[data-tile]')].map(tile => tile.getBoundingClientRect())
    expect(cells.slice(0, 4).map(tile => tile.top)).toEqual(Array(4).fill(cells[0]!.top))
    expect(cells[4]!.top).toBeGreaterThan(cells[3]!.top)
    expect(cells[0]!.left).toBe(search.left)
    expect(Math.abs(cells[3]!.right - search.right)).toBeLessThanOrEqual(0.03125)
    expect(cells[0]!.top - search.bottom).toBe(12)
    expect(cells[0]!.width).toBeGreaterThanOrEqual(44)
    const input = picker.getByRole('searchbox', { name: 'Search stickers' }).element()
    const icon = input.parentElement!.querySelector('svg')!.getBoundingClientRect()
    const inputBox = input.getBoundingClientRect()
    expect(cells[0]!.top - inputBox.bottom).toBe(18)
    const add = picker.element().querySelector<HTMLElement>('[data-sticker-add]')!
    expect([icon.width, icon.height, inputBox.height, icon.left - search.left, inputBox.left - search.left]).toEqual([16, 16, 24, 12, 36])
    expect(buttons.map(button => button.querySelector('svg')!.getBoundingClientRect().width)).toEqual([20, 20, 20])
    expect(cells[0]!.height).toBeCloseTo(cells[0]!.width)
    expect(cells[1]!.left - cells[0]!.right).toBeCloseTo(8)
    const addStyle = getComputedStyle(add)
    expect(addStyle.borderTopWidth).toBe('0px')
    expect(addStyle.borderTopLeftRadius).toBe('12px')
    expect(addStyle.backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
    if (width === 348) {
      expect(cells.slice(0, 4).map(cell => [cell.left - left, cell.width, cell.height])).toEqual([[12, 75, 75], [95, 75, 75], [178, 75, 75], [261, 75, 75]])
      expect([icon.left - left, inputBox.left - left, inputBox.width]).toEqual([24, 48, 276])
      if (import.meta.env.VITE_PHONE_2694_C_CAPTURE) {
        await document.fonts.ready
        await page.screenshot({ element: picker.element(), path: '__screenshots__/phone-2694-c/k39-favorites-348.png', animations: 'disabled' })
      }
    }



    await picker.getByRole('tab', { name: 'Gugu stickers' }).click()
    const pack = picker.getByRole('toolbar', { name: 'Gugu stickers' })
    await expect.element(pack).toBeVisible()
    const tile = pack.getByRole('button').first()
    await expect.element(tile).toBeVisible()
    expect(tile.element().getBoundingClientRect().width).toBeGreaterThanOrEqual(44)
    expect(picker.getByRole('searchbox').elements()).toHaveLength(0)
    await tile.click()
    await until('same ordinary attachment path with Favorites available', () => send.mock.calls.length === 1)
    expect(send.mock.calls[0]![0][0]?.type).toBe('image/png')
    await expect.element(picker).not.toBeInTheDocument()
  } finally {
    root.unmount(); holder.remove(); publishRendererSession('SIGNED_OUT', null)
    if (theme === undefined) delete document.documentElement.dataset.theme
    else document.documentElement.dataset.theme = theme
    document.documentElement.removeAttribute('data-phone-shell')
    await page.viewport(1600, 900)
  }
}, 15_000)

it('opens again on the stickers it showed last, without the loading tiles, while it reads them again', async () => {
  const remote = fakeLibrary(), fixture = await mountLibrary()
  const host = document.body.appendChild(document.createElement('div')), again = createRoot(host)
  const shelf = (open: boolean) => open && <CustomStickerShelf userId="test-sticker-library" query="" onPickSticker={async () => true} onSent={() => {}} />
  try {
    await fixture.add(await raster('cat.png', '#147c22'))
    await until('the sticker is shown', () => remote.items.length === 1 && !!fixture.root.querySelector('[data-tile="1"]'))
    again.render(shelf(true))
    await until('a second shelf shows it', () => !!host.querySelector('[data-tile="1"]'))
    again.render(shelf(false)); fixture.unmount()
    await until('no shelf is open', () => !document.querySelector('[data-sticker-window]'))
    await new Promise(resolve => setTimeout(resolve, 50))
    const release = remote.holdReads()
    const loading: boolean[] = []
    const watch = new MutationObserver(() => loading.push(!!host.querySelector('[data-sticker-loading]')))
    watch.observe(host, { childList: true, subtree: true })
    again.render(shelf(true))
    await until('the shelf is drawn', () => host.childElementCount > 1)
    expect(host.querySelector('[data-tile="1"]'), 'drawn while the read is still on its way').not.toBeNull()
    watch.disconnect()
    expect(loading).not.toContain(true)
    release()
  } finally { again.unmount(); host.remove(); await fixture.close() }
})

it('pastes several image/files only inside the active favorites panel, with one batch notice', async () => {
  const remote = fakeLibrary(); notices.mockClear()
  const fixture = await mountLibrary()
  try {
    const first = await raster('First.png', '#ef3251'), second = await raster('Second.png', '#14b0e1')
    const data = new DataTransfer(); data.items.add(first); data.items.add(second)
    data.items.add(new File(['not pixels'], 'broken.png', { type: 'image/png' }))
    const add = fixture.root.querySelector<HTMLButtonElement>('button[aria-label="Add sticker"]')!
    add.focus()
    const paste = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data })
    add.dispatchEvent(paste)
    expect(paste.defaultPrevented).toBe(true)
    await until('two pasted images confirmed', () => remote.items.length === 2 && notices.mock.calls.length === 1)
    expect(notices.mock.calls[0]![0].title).toMatch(/^Saved 2, Failed to save 1\. Unsupported/)
    const outside = document.body.appendChild(document.createElement('textarea'))
    outside.focus(); const composerPaste = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data })
    outside.dispatchEvent(composerPaste); expect(composerPaste.defaultPrevented).toBe(false); outside.remove()
    const plain = new DataTransfer(); plain.setData('text/plain', 'search this')
    add.focus(); const plainPaste = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: plain })
    add.dispatchEvent(plainPaste); expect(plainPaste.defaultPrevented).toBe(false)
    expect(fixture.picked).not.toHaveBeenCalled()
  } finally { await fixture.close() }
})

it('multi-select uses the same batch path and undo re-saves just the deleted sticker', async () => {
  const remote = fakeLibrary(); notices.mockClear()
  const fixture = await mountLibrary()
  try {
    const image = await raster('Restart.png', '#008d92')
    await fixture.add([image, image])
    await until('single new image and duplicate reported', () => remote.items.length === 1 && notices.mock.calls.length === 1)
    expect(notices.mock.calls[0]![0].title).toMatch(/^Saved 1, Already saved 1$/)
    const id = remote.items[0]!.id
    await page.getByRole('button', { name: 'Send Restart' }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
    await until('deleted server row', () => remote.items.length === 0)
    const undo = notices.mock.calls.find(([notice]) => notice.title === 'Sticker deleted')?.[0].action
    expect(undo.label).toBe('Undo'); undo.onClick()
    await until('new row saved from the deleted original', () => remote.items.length === 1 && remote.items[0]!.id !== id)
    expect(rpc.mock.calls.filter(([op]) => op === 'import_my_sticker_batch')).toHaveLength(3)
  } finally { await fixture.close() }
})


it('queues a second paste behind the in-flight one; neither batch shows a zero count', async () => {
  const remote = fakeLibrary(); notices.mockClear()
  const fixture = await mountLibrary()
  const release = remote.holdImports()
  const paste = async (name: string, color: string) => {
    const files = new DataTransfer()
    files.items.add(await raster(name, color))
    const add = fixture.root.querySelector<HTMLButtonElement>('button[aria-label="Add sticker"]')!
    add.focus()
    const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: files })
    add.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  }
  const writes = () => rpc.mock.calls.filter(([op]) => op === 'import_my_sticker_batch').length
  try {
    await paste('First.png', '#ef3251')
    await until('first batch waits for receipt', () => writes() === 1)
    await paste('Second.png', '#14b0e1')
    expect(writes()).toBe(1)
    release()
    await until('both batches are saved in order', () => remote.items.length === 2 && notices.mock.calls.length === 2)
    expect(remote.items.map(item => item.name)).toEqual(['First', 'Second'])
    expect(notices.mock.calls.map(([notice]) => notice.title)).toEqual(['Saved 1', 'Saved 1'])
  } finally { release(); await fixture.close() }
})

/** A composer keeps its draft's files in the chat store. */
function DraftFiles({ children }: { children: ReactNode }) {
  return <ChatStoreProvider value={chatStore(useDraftAttachmentsStore())}>{children}</ChatStoreProvider>
}

it.each(['light', 'dark'] as const)('routes real composer clipboard events to the focused %s destination', async theme => {
  const remote = fakeLibrary(); notices.mockClear()
  const html = document.documentElement
  const previousTheme = html.dataset.theme
  html.dataset.theme = theme
  html.removeAttribute('data-phone-shell')
  await page.viewport(1000, 720)
  const holder = document.body.appendChild(document.createElement('div')), root = createRoot(holder)
  holder.style.cssText = 'position:absolute;top:540px;left:180px;width:640px'
  const userId = 'test-sticker-focus-' + theme
  applyLocalePreference('en-US', false)
  publishRendererSession('SIGNED_IN', { user: { id: userId }, access_token: 'fixture-only' } as Session)
  const paste = (element: HTMLElement, clipboardData: DataTransfer) => {
    element.focus()
    expect(document.activeElement).toBe(element)
    const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData })
    element.dispatchEvent(event)
    return event
  }
  try {
    root.render(<LocalizationProvider><TooltipProvider><DraftFiles><ChatMessageComposer chatId={'sticker-focus-' + theme} currentUserId={userId}
      personalStickerShelf onSend={async () => {}} onSendAttachments={async () => {}} /></DraftFiles></TooltipProvider></LocalizationProvider>)
    await page.getByTestId('chat-composer-expressions').click()
    const picker = page.getByRole('dialog', { name: 'Emoji & stickers' })
    const inactive = new DataTransfer()
    inactive.items.add(await raster('Inactive tab.png', '#ed782a'))
    paste(picker.getByRole('tab', { name: 'Emoji', exact: true }).element() as HTMLElement, inactive)
    const images = new DataTransfer()
    images.items.add(await raster('From clipboard.png', '#a24cb5'))
    await picker.getByRole('tab', { name: 'Favorites', exact: true }).click()
    await expect.element(picker.getByRole('button', { name: 'Add sticker', exact: true })).toBeVisible()
    const search = picker.getByRole('searchbox', { name: 'Search stickers' }).element() as HTMLInputElement
    const plain = new DataTransfer(); plain.setData('text/plain', 'this stays a native search paste')
    expect(paste(search, plain).defaultPrevented).toBe(false)
    expect(paste(search, images).defaultPrevented).toBe(true)
    await expect.element(picker.getByRole('button', { name: 'Send From clipboard' })).toBeVisible()
    expect(remote.items.map(item => item.name)).toEqual(['From clipboard'])
    expect(rpc.mock.calls.filter(([op]) => op === 'import_my_sticker_batch')).toHaveLength(1)
    expect(notices.mock.calls.map(([notice]) => notice.title)).toEqual(['Saved 1'])
    const draftImages = () => holder.querySelectorAll('[data-inline-image-id], [data-slot="composer-attachment"]')
    expect(draftImages()).toHaveLength(0)
    if (import.meta.env.VITE_STICKER_B_EVIDENCE === '1') {
      await page.screenshot({ element: picker.element() as HTMLElement, path: `__screenshots__/sticker-library-b/favorites-${theme}.png` })
    }

    const editor = holder.querySelector<HTMLElement>('[contenteditable="true"]')!
    const messageImage = new DataTransfer()
    messageImage.items.add(await raster('Draft only.png', '#136b53'))
    paste(editor, messageImage)
    await until('image goes into the real composer draft instead', () =>
      editor.querySelector('[data-inline-image-id]')?.getAttribute('title') === 'Draft only.png')
    expect(draftImages()).toHaveLength(1)
    expect(remote.items.map(item => item.name)).toEqual(['From clipboard'])
  } finally {
    root.unmount(); holder.remove(); publishRendererSession('SIGNED_OUT', null)
    if (previousTheme === undefined) delete html.dataset.theme
    else html.dataset.theme = previousTheme
    await page.viewport(1600, 900)
  }
}, 15_000)

it('uses the focused detached chat window to save image clipboard data into Favorites', async () => {
  const remote = fakeLibrary()
  const detached = window.open('about:blank', 'sticker-detached-window', 'popup,width=1000,height=720')!
  const owner = detached.document.defaultView!
  const mount = owner.document.body.appendChild(owner.document.createElement('div'))
  const anchor = document.body.appendChild(document.createElement('div'))
  const root = createRoot(anchor)
  const userId = 'test-sticker-detached-focus'
  applyLocalePreference('en-US', false)
  publishRendererSession('SIGNED_IN', { user: { id: userId }, access_token: 'fixture-only' } as Session)
  try {
    flushSync(() => root.render(createPortal(<LocalizationProvider><textarea aria-label="Chat draft" /><div role="dialog" aria-label="Emoji & stickers">
      <div role="tabpanel"><SearchField aria-label="Search stickers" />
        <CustomStickerShelf userId={userId} query="" onPickSticker={async () => false} onSent={() => {}} />
      </div>
    </div></LocalizationProvider>, mount)))
    const search = () => mount.querySelector<HTMLInputElement>('input[aria-label="Search stickers"]')
    expect(mount.querySelector('[data-testid="sticker-file-picker"]')).not.toBeNull()
    expect(search()?.ownerDocument).toBe(owner.document)

    const data = new owner.DataTransfer()
    data.items.add(await raster('Detached paste.png', '#a86dee'))
    const paste = () => {
      const event = new owner.ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data })
      search()!.dispatchEvent(event)
      return event.defaultPrevented
    }
    const draft = mount.querySelector<HTMLTextAreaElement>('[aria-label="Chat draft"]')!
    draft.focus()
    expect(paste(), 'a paste outside the focused picker is not saved').toBe(false)

    search()!.focus()
    expect(owner.document.activeElement).toBe(search())
    expect(document.activeElement).not.toBe(search())
    expect(paste(), 'the focused detached Favorites panel receives the paste').toBe(true)
    await until('exactly one image saved to Favorites', () => remote.items[0]?.name === 'Detached paste')
    expect(rpc.mock.calls.filter(([op]) => op === 'import_my_sticker_batch')).toHaveLength(1)
    expect(draft.value).toBe('')
  } finally { root.unmount(); anchor.remove(); detached.close(); publishRendererSession('SIGNED_OUT', null) }
}, 15_000)

it('does not write past the existing 240-sticker capacity and reports the canonical full receipt', async () => {
  const remote = fakeLibrary(); notices.mockClear()
  remote.items.push(...stickerFixtures(240))
  const fixture = await mountLibrary()
  try {
    await fixture.add(await raster('One more.png', 'purple'))
    await until('a clear capacity notice', () => notices.mock.calls.some(([notice]) => /Failed to save 1.*library limit was reached/.test(notice.title)))
    expect(remote.items).toHaveLength(240)
    expect(notices.mock.calls.map(([notice]) => notice.action)).toEqual([undefined])
  } finally { await fixture.close() }
})

it('opens above the composer box and keeps its height from tab to tab, with stickers or with none to show', async () => {
  const remote = fakeLibrary()
  await page.viewport(1000, 760)
  const holder = document.body.appendChild(document.createElement('div')), root = createRoot(holder)
  holder.style.cssText = 'position:absolute;top:600px;left:100px;width:700px'
  const userId = 'test-sticker-panel-place'
  publishRendererSession('SIGNED_IN', { user: { id: userId }, access_token: 'fixture-only' } as Session)
  remote.items.push(...stickerFixtures(3))
  const release = remote.holdReads()
  try {
    root.render(<LocalizationProvider><TooltipProvider><ChatMessageComposer chatId="panel-place" currentUserId={userId}
      personalStickerShelf onSend={async () => {}} onSendAttachments={async () => {}} /></TooltipProvider></LocalizationProvider>)
    await page.getByTestId('chat-composer-expressions').click()
    const picker = page.getByRole('dialog', { name: 'Emoji & stickers', exact: true })
    await expect.element(picker).toBeVisible()
    const place = () => { const { top, bottom, left } = picker.element().getBoundingClientRect(); return [top, bottom, left].map(Math.round) }
    const box = holder.querySelector('[data-slot="composer"]')!.getBoundingClientRect()
    await untilStable('the popover has settled', () => place().join())
    const first = place()
    expect(first.slice(1)).toEqual([Math.round(box.top) - 8, Math.round(box.left)])
    await picker.getByRole('tab', { name: 'Favorites' }).click()
    await until('the stickers are being read', () => !!picker.element().querySelector('[data-sticker-loading]'))
    expect(place()).toEqual(first)
    release()
    await until('the stickers are listed', () => picker.element().querySelectorAll('[data-tile]').length === 4)
    expect(place()).toEqual(first)
    await picker.getByRole('searchbox').fill('nonexistent')
    await until('nothing matches', () => picker.element().querySelectorAll('[data-tile]').length === 0)
    expect(place()).toEqual(first)
    await picker.getByRole('tab', { name: 'Gugu stickers' }).click()
    await until('the pack is shown', () => picker.element().querySelectorAll('[data-tile]').length > 4)
    expect(place()).toEqual(first)
  } finally { release(); root.unmount(); holder.remove(); publishRendererSession('SIGNED_OUT', null) }
})
