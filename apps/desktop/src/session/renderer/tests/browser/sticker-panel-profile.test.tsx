/**
 * Synthetic scale appendix: deterministic identical thumbnail data at both revisions, no live account/storage.
 * Actual composer trigger, lazy picker, real Chromium layout, raster decode + scrolling. Run separately from other perf tests.
 */
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import type { Session } from '@supabase/supabase-js'
import { ChatMessageComposer } from '@/components/chat/ChatMessageComposer'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { publishRendererSession } from '@/lib/sessionPublication'
import { rendererLogger } from '@/lib/log'
import '@/lib/replica'
import '@/i18n/registerMessagingCatalog'
import '@renderer/index.css'
import '@/styles/tokens.css'

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('@/lib/supabase', async original => ({
  ...(await original<object>()), identityDb: {
    rpc: (op: string, args: Record<string, unknown>) => ({ abortSignal: () => rpc(op, args) }),
    from: (table: string) => {
      if (table !== 'user_settings') throw Error('Unexpected synthetic table: ' + table)
      const reader = { select: () => reader, eq: () => reader, maybeSingle: async () => ({ data: null, error: null }) }
      return reader
    },
  },
}))
const frame = () => new Promise<number>(r => requestAnimationFrame(r))
async function until<T>(f: () => T | null | false | undefined) {
  const deadline = performance.now() + 9000
  for (;;) { const result = f(); if (result) return result; if (performance.now() >= deadline) throw Error('Timed out waiting for a painted sticker tile'); await frame() }
}
function seed(count: number) {
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 96
  const ctx = canvas.getContext('2d')!
  return Array.from({ length: count }, (_, n) => {
    ctx.fillStyle = 'hsl(' + (n * 67 % 360) + ' 50% 70%)'; ctx.fillRect(0, 0, 96, 96)
    ctx.fillStyle = '#313743'; ctx.font = '24px sans-serif'; ctx.fillText(String(n + 1), 8, 58)
    return { id: 'cbb71874-108e-45c2-a038-' + String(n + 1).padStart(12, '0'), name: 'Sticker ' + String(n + 1),
      thumbnail_b64: canvas.toDataURL('image/png').split(',')[1], thumbnail_type: 'image/png', added_at: new Date(1700000000000 - n * 1000).toISOString(),
      revision: 1, tags: [], collection_id: null, last_picked_at: null, favorite: false }
  })
}
function firstPainted() {
  const canvas = document.querySelector<HTMLCanvasElement>('[data-sticker-window] canvas')
  if (canvas && canvas.getContext('2d')!.getImageData(48, 48, 1, 1).data[3]) return true
  const old = document.querySelector<HTMLImageElement>('[data-library-card] img')
  return old && old.complete && old.naturalWidth > 0
}
async function traverse(total: number) {
  const first = await frame()
  let prev = first, peak = 0, clicks = 0, clickPage = ''
  const intervals: number[] = [], seen = new Set<string>()
  for (;;) {
    const port = document.querySelector<HTMLElement>('[data-sticker-window], [role=list][aria-describedby]')
    if (port) {
      const tiles = [...port.querySelectorAll<HTMLElement>('[data-library-card]')]
      peak = Math.max(peak, tiles.length)
      for (const t of tiles) {
        const name = t.getAttribute('aria-label')?.match(/(?:Send|Preview) (Sticker [0-9]+)$/)?.[1]
        if (name) seen.add(name)
      }
      if (port.scrollTop + port.clientHeight >= port.scrollHeight - 1) {
        if (seen.size === total) break
        const next = nextPage(), firstKey = tiles[0]?.getAttribute('aria-label') ?? ''
        if (next && !next.disabled && clicks < 24 && clickPage !== firstKey) { clicks++; clickPage = firstKey; next.click() }
        if (next && firstKey && firstKey !== clickPage && clickPage) port.scrollTop = 0
      } else port.scrollTop += 48
    }
    const now = await frame(); intervals.push(now - prev); prev = now
    if (now - first > 30000) throw Error('Entire catalog was not reachable (' + seen.size + '/' + total + ', pages ' + clicks + ')')
  }
  const times = intervals.sort((a,b) => a-b)
  return { count: seen.size, elapsedMs: +(prev-first).toFixed(1), fps: +(1000*times.length/(prev-first)).toFixed(2), p95FrameMs: times[Math.ceil(times.length*.95)-1], peak, clicks }
}
function nextPage() { return Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent?.trim() === 'Next page') }
it('measures open-to-painted and first-page scroll for a synthetic 500-sticker shelf', async () => {
  await page.viewport(1600, 900); setLocalePreference('en-US')
  const users = 'ec6be123-31c8-4372-b458-daf28e8af2d4', rows = seed(500), metrics: unknown[] = []
  const reply = (data: unknown) => ({ data, error: null })
  let originals = 0
  rpc.mockImplementation((op, args) => {
    if (op === 'sticker_library_overview') return reply({ count: rows.length, max_count: 500, bytes: 800000, max_bytes: 25165824, duplicates: 0, favorites: 0, recent: 0, collections: [] })
    if (op === 'list_my_sticker_page') {
      if (args.p_view === 'recent') return reply({ items: [], next: null })
      const from = args.p_before_id ? rows.findIndex(row => row.id === args.p_before_id) + 1 : 0
      const items = rows.slice(from, from + 24), end = items.at(-1)!
      return reply({ items, next: from + items.length < rows.length ? { before_at: end.added_at, before_id: end.id } : null })
    }
    originals++; throw Error('Opening a panel must not request originals or mutate the account: ' + op)
  })
  publishRendererSession('SIGNED_IN', { user: { id: users }, access_token: 'synthetic-test-only' } as Session)
  const host = document.body.appendChild(document.createElement('main')); const root = createRoot(host)
  try {
    root.render(<LocalizationProvider><ChatMessageComposer chatId="benchmark-chat" currentUserId={users} personalStickerShelf onSend={async () => {}} onSendAttachments={async () => {}} /></LocalizationProvider>)
    const trigger = await until(() => document.querySelector<HTMLButtonElement>('[data-testid="chat-composer-expressions"]'))
    for (let run = 0; run < 5; run++) {
      const start = performance.now(); trigger.click()
      const dlg = await until(() => document.querySelector('[role="dialog"]'))
      // The picker opens on Emoji; select the sticker tab at its first available paint (zero human think time).
      const stickers = await until(() => dlg.querySelector<HTMLButtonElement>('[role=tab][aria-label="Favorites"]'))
      stickers.click()
      await until(firstPainted); const open = await frame() - start
      const scroll = document.querySelector<HTMLElement>('[data-sticker-window], [role=list][aria-describedby]')
      expect(scroll).toBeTruthy()
      const port = scroll!, distance = Math.min(240, port.scrollHeight - port.clientHeight)
      expect(distance).toBeGreaterThan(0)
      const frames: number[] = []
      const initial = await frame()
      let last = initial
      while (last - initial < 1200) {
        const elapsed = last - initial
        port.scrollTop = Math.round(distance * (1 - Math.cos(elapsed / 1200 * 2 * Math.PI)) / 2)
        const next = await frame(); frames.push(next - last); last = next
      }
      const sorted = [...frames].sort((a, b) => a - b)
      const mounted = port.querySelectorAll('[data-library-card]').length, visibleArea = [port.clientWidth, port.clientHeight]
      const traversal = run === 0 ? await traverse(rows.length) : undefined
      metrics.push({ run, traversal, openMs: +open.toFixed(2), fps: +(1000 * frames.length / (last - initial)).toFixed(2),
        p95FrameMs: +sorted[Math.ceil(sorted.length * .95) - 1]!.toFixed(2), distance, visibleArea,
        mounted, nextPageButton: !!nextPage() })
      // The actual trigger owns dismiss and focus; let Base UI finish unmounting before the next warm run.
      trigger.click(); await until(() => !document.querySelector('[data-library-card]'))
    }
    rendererLogger('sticker-profile').info({ count: rows.length, cold: metrics[0], warm: metrics.slice(1), originals, ua: navigator.userAgent }, 'Sticker panel profile')
    expect(originals).toBe(0)
  } finally { root.unmount(); host.remove(); publishRendererSession('SIGNED_OUT', null) }
}, 90000)
