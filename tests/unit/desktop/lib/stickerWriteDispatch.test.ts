import { afterEach, expect, it, vi } from 'vitest'
import type { Session } from '@supabase/supabase-js'
import { setAccessTokenOwner } from '@/lib/authBoundedFetch'
import { keepAuthSessionBoundary, resetAuthSessionBoundary } from '@/lib/authSessionLoss'
import { publishRendererSession } from '@/lib/sessionPublication'
import {
  markStickerPicked, reconcileStickerImport, removeSticker, updateSticker, uploadStickerBatch, writeStickerCollection,
} from '@/lib/stickers/stickerLibraryRepository'
/** The sign-in's owner as these cases need it: every pass goes as it is, a refused one is renewed by `rejected`. */
const renewOnRefusal = (rejected: (sent: string) => Promise<string | null>) => setAccessTokenOwner({ usable: async sent => sent, rejected })

// Use the actual SDK and normal auth-bound reader, but no platform storage or network.
vi.mock('@/lib/supabase', async () => {
  const { createGuguSupabaseClient } = await import('@gugu/core/cloud/supabase')
  const { authBoundedFetch: bounded } = await import('@/lib/authBoundedFetch')
  const { getRendererAccessToken } = await import('@/lib/sessionPublication')
  return { identityDb: createGuguSupabaseClient({ schema: 'identity',
    accessToken: async () => getRendererAccessToken(), wrapFetch: next => (input, init) => bounded(input, init, next),
  }) }
})

const id = '00113344-5566-4777-8888-9999aaaabbbb'
const owner = 'signed-test-account'
function token(stamp: string, subject = owner) {
  return 'fixture.' + Buffer.from(JSON.stringify({ sub: subject, role: 'authenticated', stamp })).toString('base64url') + '.synthetic'
}
function publish(access: string | null = token('current'), subject = owner) {
  keepAuthSessionBoundary()
  publishRendererSession('SIGNED_IN', { user: { id: subject }, ...(access ? { access_token: access } : {}) } as Session)
}
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}
const picture = new Blob([Uint8Array.of(1, 2, 3)], { type: 'image/png' })
const sticker = { id, name: 'Cat', tags: [], collectionId: null, picture, thumbnail: picture }
const base = { id, revision: 3 }
const positive = { id, status: 'imported', existing_id: null }

afterEach(() => {
  publishRendererSession('SIGNED_OUT', null)
  resetAuthSessionBoundary()
  setAccessTokenOwner(null)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('sends one identity write after a lost 401 acknowledgement and reconciles using only a separate normal read', async () => {
  publish()
  const renewed = token('renewed')
  const recover = vi.fn(async () => { publish(renewed); return renewed })
  renewOnRefusal(recover)
  const wire = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    if (path.endsWith('/import_my_sticker_batch')) return json({ code: 'PGRST301' }, 401)
    if (path.endsWith('/check_my_sticker_imports') && new Headers(init?.headers).get('authorization') === `Bearer ${renewed}`) return json([positive])
    throw new Error('unexpected mocked request')
  })
  vi.stubGlobal('fetch', wire)
  await expect(uploadStickerBatch(owner, [sticker])).rejects.toMatchObject({ code: 'uncertain' })
  await vi.waitFor(() => expect(recover).toHaveBeenCalledOnce())
  expect(wire).toHaveBeenCalledOnce()
  const [target, sent] = wire.mock.calls[0]!
  expect(new URL(String(target)).pathname).toBe('/rest/v1/rpc/import_my_sticker_batch')
  expect(sent?.method).toBe('POST')
  expect(sent?.redirect).toBe('error')
  expect(new Headers(sent?.headers).get('authorization')).toBe(`Bearer ${token('current')}`)
  expect(new Headers(sent?.headers).get('content-profile')).toBe('identity')
  expect(JSON.parse(String(sent?.body)).p_items).toMatchObject([{ id, name: 'Cat', picture_b64: 'AQID' }])
  await expect(reconcileStickerImport(owner, [id])).resolves.toEqual([{ id, status: 'imported' }])
  expect(wire.mock.calls.map(([input]) => new URL(String(input)).pathname.split('/').at(-1))).toEqual(['import_my_sticker_batch', 'check_my_sticker_imports'])
  expect(wire.mock.lastCall?.[1]?.redirect).toBeUndefined()
})

it('leaves ordinary token renewal/replay in the non-mutation transport', async () => {
  publish()
  const renewed = token('renewed')
  renewOnRefusal(async () => { publish(renewed); return renewed })
  const wire = vi.fn(async (_target: RequestInfo | URL, init?: RequestInit) =>
    new Headers(init?.headers).get('authorization') === `Bearer ${renewed}` ? json([positive]) : json({ code: 'PGRST301' }, 401))
  vi.stubGlobal('fetch', wire)
  await expect(reconcileStickerImport(owner, [id])).resolves.toEqual([{ id, status: 'imported' }])
  expect(wire.mock.calls.map(([, init]) => new Headers(init?.headers).get('authorization'))).toEqual([`Bearer ${token('current')}`, `Bearer ${renewed}`])
  expect(wire.mock.calls.map(([, init]) => init?.redirect)).toEqual([undefined, undefined])
})

it.each([
  ['mark_my_sticker_picked', () => markStickerPicked(owner, id)],
  ['update_my_sticker', () => updateSticker(owner, base, { name: 'Cat', tags: [], collectionId: null, favorite: true })],
  ['remove_my_sticker', () => removeSticker(owner, base)],
  ['write_my_sticker_collection', () => writeStickerCollection(owner, { id, name: 'Plans', revision: null, delete: false })],
] as const)('does not automatically dispatch %s again after a transient 503', async (op, act) => {
  publish()
  const wire = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => json({ code: 'fixture-unavailable' }, 503))
  vi.stubGlobal('fetch', wire)
  await expect(act()).rejects.toMatchObject({ code: 'uncertain' })
  expect(wire).toHaveBeenCalledOnce()
  expect(new URL(String(wire.mock.lastCall?.[0])).pathname).toBe(`/rest/v1/rpc/${op}`)
  expect(wire.mock.lastCall?.[1]?.redirect).toBe('error')
})

it('does not make a request without an actor token or if the owning generation ends before SDK dispatch', async () => {
  const wire = vi.fn(async () => json('ok'))
  vi.stubGlobal('fetch', wire)
  publish(null)
  await expect(removeSticker(owner, base)).rejects.toMatchObject({ code: 'revoked' })
  publish()
  const pending = removeSticker(owner, base)
  publish(token('other', 'other-account'), 'other-account')
  await expect(pending).rejects.toMatchObject({ code: 'revoked' })
  expect(wire).not.toHaveBeenCalled()
})

it('does not equate a malformed mutation acknowledgement with a confirmed result', async () => {
  publish()
  const wire = vi.fn(async () => json({ unexpected: 'ok' }))
  vi.stubGlobal('fetch', wire)
  await expect(removeSticker(owner, base)).rejects.toMatchObject({ code: 'uncertain' })
  expect(wire).toHaveBeenCalledOnce()
})
