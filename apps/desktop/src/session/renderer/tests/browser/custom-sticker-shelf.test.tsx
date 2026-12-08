import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import type { Session } from '@supabase/supabase-js'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { CustomStickerShelf } from '@/components/chat/CustomStickerShelf'
import { listShelfStickers } from '@/lib/stickers/customStickerShelf'
import { publishRendererSession } from '@/lib/sessionPublication'
import { applyLocalePreference } from '@/i18n/runtime'

const { request } = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('@/lib/supabase', () => ({ identityDb: {
  rpc: (name: string, args: Record<string, string>) => ({ abortSignal: (signal: AbortSignal) => request(name, args, signal) }),
} }))

// Only the network boundary is replaced. File selection, raster codec, stored payload, object URLs, scene changes,
// and the File that the composer stages are real. DB grants/isolation and atomic quotas belong to companion SQL tests.
it('imports without sending, reopens the synced gallery with empty client memory, stages, then confirms deletion', async () => {
  applyLocalePreference('en-US', false)
  let remote: Record<string, string> | undefined, failRefresh = false
  request.mockImplementation(async (op: string, args: Record<string, string>) => {
    if (op === 'save_my_sticker') { remote = { ...args }; failRefresh = true }
    if (op === 'list_my_stickers' && failRefresh) { failRefresh = false; return { data: null, error: { code: '', message: 'connection lost' } } }
    if (op === 'delete_my_sticker') remote = undefined
    const row = remote && { id: remote.p_id, name: remote.p_name, added_at: '2026-01-02T03:04:05Z',
      thumbnail_b64: remote.p_thumbnail_b64, thumbnail_type: remote.p_thumbnail_type }
    const data = op === 'list_my_stickers' ? (row ? [row] : []) : op === 'read_my_sticker' && row && remote
      ? { ...row, picture_b64: remote.p_picture_b64, picture_type: remote.p_picture_type } : null
    return { data, error: null }
  })
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  const picked = vi.fn<(file: File) => void>()
  const session = { user: { id: 'test-sticker-account' } } as Session
  const open = async () => {
    publishRendererSession('SIGNED_IN', session)
    await act(async () => { root.render(<CustomStickerShelf userId={session.user.id} onPickFile={picked} />) })
  }
  try {
    await open()
    await until('empty authenticated shelf loaded', () => !!container.textContent?.includes('No stickers yet.'))
    const canvas = new OffscreenCanvas(800, 400)
    canvas.getContext('2d')!.fillRect(0, 0, 800, 400)
    const original = new File([await canvas.convertToBlob({ type: 'image/png' })], 'Party cat.png', { type: 'image/png' })
    const transfer = new DataTransfer()
    transfer.items.add(original)
    await act(async () => {
      const input = container.querySelector<HTMLInputElement>('input[type="file"]')!
      input.files = transfer.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await until('a confirmed import is distinguished from the failed refresh', () => !!container.textContent?.includes('Saved, but the latest list'))
    await page.getByRole('button', { name: 'Try again' }).click() // Refresh only; never replay the save.
    expect(request.mock.calls.filter(([op]) => op === 'save_my_sticker')).toHaveLength(1)
    await until('user-uploaded sticker is drawn from its thumbnail', () => (container.querySelector('img')?.naturalWidth ?? 0) > 0)
    expect(picked).not.toHaveBeenCalled()

    await act(async () => { root.render(null) })
    publishRendererSession('SIGNED_OUT', null) // Reopening cannot rely on a local copy.
    await open()
    await page.getByRole('button', { name: 'Attach Party cat' }).click()
    await until('the composer receives a File', () => picked.mock.calls.length > 0)
    const file = picked.mock.calls[0]![0]
    expect(file.name).toBe('Party cat.webp')
    const bitmap = await createImageBitmap(file)
    try { expect([bitmap.width, bitmap.height]).toEqual([512, 256]) } finally { bitmap.close() }

    await page.getByRole('button', { name: 'Manage' }).click()
    await page.getByRole('button', { name: 'Remove Party cat' }).click()
    expect(remote).toBeDefined() // Selecting in manage mode alone does not delete.
    await page.getByRole('button', { name: 'Remove', exact: true }).click()
    await until('the authoritative shelf has no stickers after deletion', () => !!container.textContent?.includes('No stickers yet.'))
    expect(remote).toBeUndefined()
    expect(picked).toHaveBeenCalledTimes(1)
  } finally {
    await act(async () => root.unmount())
    container.remove()
    publishRendererSession('SIGNED_OUT', null)
  }
})

it('shows a warm thumbnail as a noninteractive snapshot until a fresh server list is available', async () => {
  applyLocalePreference('en-US', false)
  const session = { user: { id: 'test-warm-sticker-account' } } as Session
  publishRendererSession('SIGNED_IN', session)
  const row = { id: 'e0374c74-3a0d-4bf3-b6a6-379b8b95a49b', name: 'Earlier', added_at: new Date().toISOString(),
    thumbnail_b64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jcesAAAAASUVORK5CYII=', thumbnail_type: 'image/png' }
  let resolve!: (data: unknown) => void
  request.mockReset().mockResolvedValueOnce({ data: [row], error: null }).mockImplementationOnce(() => new Promise(r => { resolve = r }))
  await listShelfStickers(session.user.id)
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  try {
    await act(async () => { root.render(<CustomStickerShelf userId={session.user.id} onPickFile={vi.fn()} />) })
    const cached = container.querySelector<HTMLButtonElement>('[aria-label="Attach Earlier"]')!
    expect(cached.disabled).toBe(true)
    expect(container.textContent).toContain('Showing the last synced shelf.')
    cached.click()
    expect(request).toHaveBeenCalledTimes(2) // Only the prime + authoritative list; no stale read/write.
    await act(async () => { resolve({ data: [], error: null }) })
    await until('stale deleted thumbnail no longer displayed', () => !!container.textContent?.includes('No stickers yet.'))
    expect(container.querySelector('[aria-label="Attach Earlier"]')).toBeNull()
  } finally {
    await act(async () => root.unmount())
    container.remove()
    publishRendererSession('SIGNED_OUT', null)
  }
})
