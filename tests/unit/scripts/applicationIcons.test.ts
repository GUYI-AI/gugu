// @vitest-environment node
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import sharp from 'sharp'
import { prepareApplicationIcons, validateApplicationIcons } from '../../../scripts/build/application-icons.mts'
import type { ApplicationIconCatalog } from '../../../apps/desktop/shared/application-icon'

const alpha = 'https://alpha.example.invalid'
const beta = 'https://beta.example.invalid:8443'
const catalog = { icons: [{ id: 'first' }, { id: 'second' }], servers: { [alpha]: 'first', [beta]: 'second' } }
const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function fixture(config: ApplicationIconCatalog) {
  const dir = await mkdtemp(join(tmpdir(), 'app-icons-'))
  dirs.push(dir)
  const source = join(dir, 'assets/application-icons')
  await mkdir(source, { recursive: true })
  await mkdir(join(dir, 'apps/desktop/shared'), { recursive: true })
  await writeFile(join(dir, 'apps/desktop/shared/application-icons.json'), JSON.stringify(config))
  return { dir, source, out: join(dir, '.local/application-icons') }
}

describe('packaged server icon catalog', () => {
  it('supports aliases of one origin and multiple server identities', () => {
    expect(validateApplicationIcons({ ...catalog, servers: { ...catalog.servers, 'https://c.example.invalid': 'first' } }))
      .toEqual(['first', 'second'])
  })

  it.each(['../outside', 'Default', 'default', 'auto', 'con', 'com9', 'aux', 'lpt3', 'nul', 'prn', 'a'.repeat(33)])(
    'refuses unsafe or reserved file identifiers (%s)', id => {
      expect(() => validateApplicationIcons({ icons: [{ id }], servers: { [alpha]: id } })).toThrow()
    })

  it.each(['http://alpha.example.invalid', alpha + '/', alpha + '?x=1', alpha + '/nested', alpha + ':443',
    'https://user@alpha.example.invalid', '*.example.invalid', 'https://*.example.invalid'])('rejects noncanonical origin %s', origin => {
    expect(() => validateApplicationIcons({ icons: [{ id: 'first' }], servers: { [origin]: 'first' } })).toThrow()
  })

  it('rejects duplicates, unreferenced files and missing identifiers', () => {
    expect(() => validateApplicationIcons({ ...catalog, icons: [...catalog.icons, { id: 'first' }] })).toThrow()
    expect(() => validateApplicationIcons({ ...catalog, servers: { [alpha]: 'first' } })).toThrow()
    expect(() => validateApplicationIcons({ ...catalog, servers: { [alpha]: 'third' } })).toThrow()
  })

  it('ships no extra assets with an empty community catalog', async () => {
    const { dir, out } = await fixture({ icons: [], servers: {} })
    await expect(prepareApplicationIcons(dir)).resolves.toEqual([])
    await expect(readdir(out)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('only packages listed artwork and preserves its pixel identity in PNG and ICO', async () => {
    const { dir, source, out } = await fixture(catalog)
    const color = { first: '#e75230', second: '#078157' }
    for (const [id, background] of Object.entries(color)) {
      await sharp({ create: { width: 1024, height: 1024, channels: 3, background } }).png().toFile(join(source, id + '.png'))
    }
    await writeFile(join(source, 'unlisted.png'), 'unlisted')
    await prepareApplicationIcons(dir, 'win32')
    expect((await readdir(out)).sort()).toEqual(['first.ico', 'first.png', 'second.ico', 'second.png'])
    for (const [id, background] of Object.entries(color)) {
      const icon = await readFile(join(out, id + '.ico'))
      const count = icon.readUInt16LE(4)
      expect(icon.readUInt16LE(2)).toBe(1)
      expect(count).toBe(9)
      let end = 6 + count * 16
      for (let i = 0; i < count; i++) {
        const row = 6 + 16 * i
        expect(icon.readUInt32LE(row + 12)).toBe(end)
        const start = end
        end += icon.readUInt32LE(row + 8)
        const { data, info } = await sharp(icon.subarray(start, end)).raw().toBuffer({ resolveWithObject: true })
        expect(info.width).toBe(icon[row] || 256)
        expect(info.height).toBe(info.width)
        expect(data.subarray(0, 3).toString('hex')).toBe(background.slice(1))
      }
      expect(end).toBe(icon.length)
      const png = await sharp(join(out, id + '.png')).metadata()
      expect(png).toMatchObject({ width: 1024, height: 1024, format: 'png', hasAlpha: false })
    }
    const config = join(dir, 'apps/desktop/shared/application-icons.json')
    await writeFile(join(out, 'keep.txt'), 'unrelated')
    await writeFile(config, JSON.stringify({ icons: [], servers: {} }))
    await prepareApplicationIcons(dir)
    expect(await readdir(out)).toEqual(['keep.txt'])
  })

  it('fails on missing, wrong-sized or transparent artwork', async () => {
    const { dir, source } = await fixture(catalog)
    await expect(prepareApplicationIcons(dir)).rejects.toThrow()
    const path = join(source, 'first.png')
    await sharp({ create: { width: 16, height: 16, channels: 3, background: 'red' } }).png().toFile(path)
    await expect(prepareApplicationIcons(dir)).rejects.toThrow(/1024/)
    await sharp({ create: { width: 1024, height: 1024, channels: 4, background: 'transparent' } }).png().toFile(path)
    await expect(prepareApplicationIcons(dir)).rejects.toThrow(/alpha/)
  })

  it.skipIf(process.platform === 'win32')('refuses symlinks instead of bundling their targets', async () => {
    const { dir, source } = await fixture(catalog)
    await symlink('other.png', join(source, 'first.png'))
    await expect(prepareApplicationIcons(dir)).rejects.toThrow(/regular file/)
  })
})
