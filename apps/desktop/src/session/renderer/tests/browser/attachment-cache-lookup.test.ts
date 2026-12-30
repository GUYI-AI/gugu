import { afterEach, expect, it, vi } from 'vitest'
import { blobSha256 } from '@gugu/core/shared/fileDigest'
import { attachmentCache, fullKey, keptAttachmentCopy } from '@/lib/fileAccess'

vi.mock('@/lib/sessionPublication', async original => ({
  ...await original<object>(), getRendererSession: () => ({ user: { id: 'reader' } }),
}))

const original = new Blob(['this attachment'])
const otherCache = 'attachment-lookup-other'
const name = 'gugu-attachments-v1'

afterEach(async () => {
  await Promise.all([caches.delete(otherCache), caches.delete(name)])
})

it('does not create a cache on a miss or take an identical URL from another cache', async () => {
  const sha = await blobSha256(original)
  await caches.delete(name)
  await (await caches.open(otherCache)).put(fullKey('reader', sha), new Response(original))
  expect(await keptAttachmentCopy(sha, 'text/plain')).toBeNull()
  expect(await caches.has(name)).toBe(false)
})

it('reads only the current account and still verifies its bytes', async () => {
  const sha = await blobSha256(original)
  const cache = await attachmentCache()
  await cache.put(fullKey('other', sha), new Response(original))
  expect(await keptAttachmentCopy(sha, 'text/plain')).toBeNull()
  const key = fullKey('reader', sha)
  await cache.put(key, new Response('corrupt'))
  expect(await keptAttachmentCopy(sha, 'text/plain')).toBeNull()
  await cache.put(key, new Response(original))
  const kept = await keptAttachmentCopy(sha, 'text/plain')
  expect(kept?.type).toBe('text/plain')
  expect(await kept?.text()).toBe('this attachment')
})
