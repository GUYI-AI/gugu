import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import type { Session } from '@supabase/supabase-js'
import { CustomStickerShelf } from '@/components/chat/CustomStickerShelf'
import { StickerImportPanel } from '@/components/chat/sticker-library/StickerImportPanel'
import { StickerLibraryError } from '@/lib/stickers/stickerLibraryModels'
import { publishRendererSession } from '@/lib/sessionPublication'
import { applyLocalePreference } from '@/i18n/runtime'
import { until } from '../../../../../../../tests/support/awaitCondition'

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('@/lib/supabase', () => ({ identityDb: {
  rpc: (op: string, args: Record<string, unknown>) => ({ abortSignal: (signal: AbortSignal) => rpc(op, args, signal) }),
} }))
vi.mock('@/lib/stickers/stickerWriteTransport', () => ({ stickerWriteDb: {
  rpc: (op: string, args: Record<string, unknown>) => ({ retry: () => ({ setHeader: () => ({ abortSignal: (signal: AbortSignal) => rpc(op, args, signal) }) }) }),
} }))

type Remote = { id: string; name: string; tags: string[]; collection_id: string | null; thumbnail_type: string
  thumbnail_b64: string; picture_b64: string; picture_type: string; favorite: boolean; revision: number; last_picked_at: string | null; added_at: string }

const reply = (data: unknown) => ({ data, error: null })
function fakeLibrary() {
  const items: Remote[] = []
  const receipts: { id: string; status: string }[] = []
  let dropAcknowledgement = false
  rpc.mockReset().mockImplementation(async (name: string, args: Record<string, unknown>) => {
    switch (name) {
      case 'sticker_library_overview': return reply({ count: items.length, max_count: 240, bytes: 1000, max_bytes: 25165824,
        duplicates: 0, favorites: items.filter(x => x.favorite).length, recent: items.filter(x => x.last_picked_at).length, collections: [] })
      case 'list_my_sticker_page': {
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
  return { items, loseNextAck: () => { dropAcknowledgement = true } }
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
  const picked = vi.fn<(file: File) => boolean>().mockReturnValue(true)
  const session = { user: { id: 'test-sticker-library' }, access_token: 'fixture-only' } as Session
  publishRendererSession('SIGNED_IN', session)
  render.render(<CustomStickerShelf userId={session.user.id} onPickFile={picked} />)
  await until('library can be imported into', () => Array.from(root.querySelectorAll('button'))
    .some(button => button.textContent?.trim() === 'Import images' && !button.disabled))
  return {
    root, picked,
    close: async () => {
      render.unmount()
      root.remove()
      publishRendererSession('SIGNED_OUT', null)
    },
    add: async (files: File[]) => {
      await page.getByRole('button', { name: 'Import images', exact: true }).click()
      const transfer = new DataTransfer()
      files.forEach(file => transfer.items.add(file))
      const input = root.querySelector<HTMLInputElement>('input[type=file]')!
      input.files = transfer.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
    },
  }
}

it('reviews bulk files before private upload, reports exact duplicates, then manages and stages a favorite', async () => {
  const remote = fakeLibrary()
  const fixture = await mountLibrary()
  try {
    const cat = await raster('Party cat.png', '#147c22')
    await fixture.add([cat, new File([cat], 'Same image.png', { type: 'image/png' }), new File(['not a raster'], 'bad.png', { type: 'image/png' })])
    expect(remote.items).toHaveLength(0)
    expect(fixture.picked).not.toHaveBeenCalled()
    await page.getByRole('button', { name: 'Upload 3 images' }).click()
    await until('the per-file report reports a duplicate and invalid image', () =>
      !!fixture.root.textContent?.includes('Duplicate image at import time') && !!fixture.root.textContent?.includes('Unsupported or unreadable image'))
    expect(remote.items).toHaveLength(1)
    expect(fixture.picked).not.toHaveBeenCalled()

    await page.getByRole('button', { name: 'Back to library' }).click()
    await page.getByRole('button', { name: 'Favorite Party cat' }).click()
    await page.getByRole('button', { name: 'Favorites', exact: true }).click()
    await page.getByRole('button', { name: 'Preview Party cat', exact: true }).click()
    expect(fixture.picked).not.toHaveBeenCalled()
    await page.getByRole('button', { name: 'Add image to draft', exact: true }).click()
    await page.getByRole('button', { name: 'Back to library', exact: true }).click()
    await until('a real normalized file, not its URL, is staged', () => !!fixture.picked.mock.calls.length)
    const bitmap = await createImageBitmap(fixture.picked.mock.calls[0]![0])
    try { expect([bitmap.width, bitmap.height]).toEqual([512, 256]) } finally { bitmap.close() }
    await page.getByRole('button', { name: 'Recently picked' }).click()
    await page.getByRole('button', { name: 'Manage', exact: true }).click()
    await page.getByRole('button', { name: 'Edit Party cat' }).click()
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Office cat')
    await page.getByRole('textbox', { name: 'Tags (comma-separated)' }).fill('desk,work')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await until('the cross-device catalog stores the revisioned edits', () => remote.items[0]?.name === 'Office cat')
    expect(remote.items[0]?.tags).toEqual(['desk', 'work'])
    expect(fixture.picked).toHaveBeenCalledTimes(1)
  } finally { await fixture.close() }
})

it('reconciles lost acknowledgements from durable receipts without resending raster bytes', async () => {
  const remote = fakeLibrary()
  const fixture = await mountLibrary()
  try {
    await fixture.add([await raster('Dog.png', 'navy')])
    remote.loseNextAck()
    await page.getByRole('button', { name: 'Upload 1 image' }).click()
    await page.getByRole('button', { name: 'Check upload status' }).click()
    await until('receipt shows completed import', () => !!fixture.root.textContent?.includes('Added'))
    expect(rpc.mock.calls.filter(([op]) => op === 'import_my_sticker_batch')).toHaveLength(1)
    expect(rpc.mock.calls.filter(([op]) => op === 'check_my_sticker_imports')).toHaveLength(1)
    expect(remote.items).toHaveLength(1)
    expect(fixture.picked).not.toHaveBeenCalled()
  } finally { await fixture.close() }
})


it('vetoes the write when a reviewed chat source is revoked before explicit upload', async () => {
  fakeLibrary()
  applyLocalePreference('en-US', false)
  const host = document.body.appendChild(document.createElement('div'))
  const view = createRoot(host)
  const session = { user: { id: 'test-reviewed-chat-source' }, access_token: 'fixture-only' } as Session
  publishRendererSession('SIGNED_IN', session)
  let allowed = true
  try {
    const trustedForReview = await raster('Shared cat.png', 'green')
    view.render(<StickerImportPanel userId={session.user.id} initialFiles={[trustedForReview]} initialPreview={trustedForReview} fixedSource collections={[]}
      beforeCommit={async () => { if (!allowed) throw new StickerLibraryError('sourceChanged') }} onComplete={() => undefined} />)
    await until('the locally normalized source preview appears before confirmation', () => (host.querySelector('img')?.naturalWidth ?? 0) > 0)
    expect(rpc.mock.calls.filter(([op]) => op === 'import_my_sticker_batch')).toHaveLength(0)
    allowed = false
    await page.getByRole('button', { name: 'Upload 1 image', exact: true }).click()
    await until('revoked source is clearly refused', () => !!host.textContent?.includes('no longer available to copy'))
    expect(rpc.mock.calls.filter(([op]) => op === 'import_my_sticker_batch')).toHaveLength(0)
    expect(host.querySelector('img')).toBeNull()
  } finally {
    view.unmount()
    host.remove()
    publishRendererSession('SIGNED_OUT', null)
  }
})

it('releases every thumbnail object URL when a gallery is reopened repeatedly', async () => {
  const remote = fakeLibrary()
  const canvas = new OffscreenCanvas(1, 1)
  canvas.getContext('2d')!.fillRect(0, 0, 1, 1)
  const image = await canvas.convertToBlob({ type: 'image/png' })
  const encoded = btoa(String.fromCharCode(...new Uint8Array(await image.arrayBuffer())))
  remote.items.push({
    id: '82d5f8eb-0e7f-423f-be32-730d8caedaef', name: 'Held cat', tags: [], collection_id: null,
    thumbnail_type: image.type, thumbnail_b64: encoded, picture_type: image.type, picture_b64: encoded,
    added_at: '2026-01-02T03:04:05.000Z', last_picked_at: null, favorite: false, revision: 1,
  })
  // Only local output addresses are hooked. PNG/JPEG RGB classes do not themselves keep a URL.
  const acquire = vi.spyOn(URL, 'createObjectURL')
  const release = vi.spyOn(URL, 'revokeObjectURL')
  try {
    for (let attempt = 0; attempt < 8; attempt++) {
      const fixture = await mountLibrary()
      try {
        await expect.poll(() => acquire.mock.results.length, { timeout: 5000 }).toBeGreaterThan(attempt)
        expect(fixture.root.querySelector('img')).not.toBeNull()
      } finally { await fixture.close() }
    }
    const created = acquire.mock.results.flatMap(result => result.type === 'return' ? [result.value] : [])
    expect(created.length).toBeGreaterThanOrEqual(8)
    expect(new Set(release.mock.calls.map(([url]) => url))).toEqual(new Set(created))
    expect(rpc.mock.calls.some(([op]) => op === 'read_my_sticker')).toBe(false)
  } finally {
    acquire.mockRestore()
    release.mockRestore()
  }
})
