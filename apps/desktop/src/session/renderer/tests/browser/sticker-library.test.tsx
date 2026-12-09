import '@renderer/index.css'
import '@/styles/tokens.css'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import type { Session } from '@supabase/supabase-js'
import { CustomStickerShelf } from '@/components/chat/CustomStickerShelf'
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
    add: async (files: File[]) => {
      await page.getByRole('button', { name: 'Import images', exact: true }).click()
      const transfer = new DataTransfer()
      files.forEach(file => transfer.items.add(file))
      const input = document.querySelector<HTMLInputElement>('input[type=file]')!
      input.files = transfer.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
    },
  }
}

it('imports in a separate dialog, reports duplicates and invalid inputs, directly sends, and renames a saved sticker', async () => {
  const remote = fakeLibrary()
  const fixture = await mountLibrary()
  try {
    const cat = await raster('Party cat.png', '#147c22')
    await fixture.add([cat, new File([cat], 'Same image.png', { type: 'image/png' }), new File(['not a raster'], 'bad.png', { type: 'image/png' })])
    expect(remote.items).toHaveLength(0)
    expect(fixture.picked).not.toHaveBeenCalled()
    await page.getByRole('button', { name: 'Upload 3 images' }).click()
    await until('the per-file report reports a duplicate and invalid image', () =>
      !!document.body.textContent?.includes('Duplicate image at import time') && !!document.body.textContent?.includes('Unsupported or unreadable image'))
    expect(remote.items).toHaveLength(1)
    expect(fixture.picked).not.toHaveBeenCalled()

    await page.getByRole('button', { name: 'Close', exact: true }).click()
    const card = page.getByRole('button', { name: 'Send Party cat' })
    await card.click()
    await until('one dedicated sticker message', () => fixture.picked.mock.calls.length === 1)
    expect(fixture.picked.mock.calls[0]![0]).toBe(remote.items[0]!.id)
    await card.click({ button: 'right' })
    await page.getByRole('textbox', { name: 'Name' }).fill('Office cat')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await until('revisioned edit persisted', () => remote.items[0]?.name === 'Office cat')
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
    await until('receipt shows completed import', () => !!document.body.textContent?.includes('Added'))
    expect(rpc.mock.calls.filter(([op]) => op === 'import_my_sticker_batch')).toHaveLength(1)
    expect(rpc.mock.calls.filter(([op]) => op === 'check_my_sticker_imports')).toHaveLength(1)
    expect(remote.items).toHaveLength(1)
    expect(fixture.picked).not.toHaveBeenCalled()
  } finally { await fixture.close() }
})
