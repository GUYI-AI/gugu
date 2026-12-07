import JSZip from 'jszip'
import { expect, it } from 'vitest'
import { assertArchiveWithinLimits, readZipEntryCapped } from './safe-zip'

/** Load files into a real archive and read it back, the way a chat-delivered zip arrives. */
async function archive(files: Record<string, string>): Promise<JSZip> {
  const zip = new JSZip()
  for (const [name, content] of Object.entries(files)) zip.file(name, content)
  return JSZip.loadAsync(await zip.generateAsync({ type: 'uint8array' }))
}

it('reads an entry under the cap and refuses one past it, by real inflated size', async () => {
  // 'x' repeated compresses to a few bytes but inflates to 5000: the cap must see the inflated size, not the stored one.
  const zip = await archive({ 'small.json': '{"a":1}', 'bomb.txt': 'x'.repeat(5000) })
  expect(new TextDecoder().decode(await readZipEntryCapped(zip.file('small.json')!, 1024, 'too big'))).toBe('{"a":1}')
  await expect(readZipEntryCapped(zip.file('bomb.txt')!, 1024, 'too big')).rejects.toThrow('too big')
})

it('passes an archive within the limits', async () => {
  const zip = await archive({ 'a.txt': 'x'.repeat(100), 'b.txt': 'y'.repeat(100) })
  await expect(assertArchiveWithinLimits(Object.values(zip.files), { maxEntryBytes: 1000, maxTotalBytes: 1000 }, 'bomb')).resolves.toBeUndefined()
})

it('refuses when one entry inflates past the per-entry limit', async () => {
  const zip = await archive({ 'a.txt': 'x'.repeat(2000) })
  await expect(assertArchiveWithinLimits(Object.values(zip.files), { maxEntryBytes: 1000, maxTotalBytes: 100_000 }, 'bomb')).rejects.toThrow('bomb')
})

it('refuses when the entries together inflate past the total limit', async () => {
  const zip = await archive({ 'a.txt': 'x'.repeat(600), 'b.txt': 'y'.repeat(600) })
  await expect(assertArchiveWithinLimits(Object.values(zip.files), { maxEntryBytes: 1000, maxTotalBytes: 1000 }, 'bomb')).rejects.toThrow('bomb')
})
