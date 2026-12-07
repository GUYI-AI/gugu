import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { summarizeAppBundle } from '../../components/appBundle/summarizeAppBundle'
import { inflateEntry, originalName } from './untrusted-zip'

/** A deflated zip whose one entry claims, in both headers, to unpack to `declared` bytes. */
async function lyingZip(name: string, content: Uint8Array, declared: number): Promise<Uint8Array> {
  const zip = new JSZip()
  zip.file(name, content, { date: new Date(0), compression: 'DEFLATE' })
  const bytes = new Uint8Array(await zip.generateAsync({ type: 'uint8array' }))
  const view = new DataView(bytes.buffer)
  for (let at = 0; at < bytes.length - 4; at += 1) {
    const signature = view.getUint32(at, true)
    if (signature === 0x04034b50) view.setUint32(at + 22, declared, true)
    if (signature === 0x02014b50) view.setUint32(at + 24, declared, true)
  }
  return bytes
}

const MiB = 1024 * 1024

describe('inflateEntry', () => {
  it('counts the bytes inflation produces, not the size the zip declares', async () => {
    const zip = await JSZip.loadAsync(await lyingZip('word/document.xml', new Uint8Array(8 * MiB), 16))
    const entry = zip.file('word/document.xml')!
    let seen = 0
    await expect(inflateEntry(entry, (bytes) => ((seen = bytes) > MiB ? 'too big' : null))).rejects.toThrow('too big')
    // It stopped within a chunk of the limit, not after inflating all 8 MiB.
    expect(seen).toBeLessThan(2 * MiB)
  })

  it('returns the whole entry when it fits', async () => {
    const content = new TextEncoder().encode('{"id":"ok"}')
    const zip = await JSZip.loadAsync(await lyingZip('manifest.json', content, content.length))
    expect(new TextDecoder().decode(await inflateEntry(zip.file('manifest.json')!, () => null))).toBe('{"id":"ok"}')
  })
})

describe('originalName', () => {
  it('is the name the archive wrote, before JSZip rewrites `..`', async () => {
    const zip = new JSZip()
    zip.file('x.json', '{}')
    const entry = zip.files['x.json']!
    delete zip.files['x.json']
    entry.name = 'assets/../manifest.json'
    zip.files['assets/../manifest.json'] = entry
    const loaded = await JSZip.loadAsync(await zip.generateAsync({ type: 'uint8array' }))
    expect(Object.values(loaded.files).map(originalName)).toEqual(['assets/../manifest.json'])
  })
})

describe('a .guguext card', () => {
  it('does not read a manifest that unpacks past its limit, whatever the zip declares', async () => {
    const manifest = new TextEncoder().encode(`{"id":"bomb"}${' '.repeat(2 * MiB)}`)
    const summary = await summarizeAppBundle(await lyingZip('manifest.json', manifest, 64), '1.0.0')
    expect(summary).toEqual({ ok: false, problem: `manifest.json is larger than ${MiB} bytes` })
  })
})
