// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { crc32, deflateSync } from 'node:zlib'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, expect, it, vi } from 'vitest'
import { applicationIconInputs, releaseIconInputs } from '../../../scripts/build/application-icon-catalog.mts'
import { prepareApplicationIcons } from '../../../scripts/build/application-icons.mts'
import { stageApplicationIcons } from '../../../scripts/build/stage-application-icons.mts'
import { prepareAndroidApplicationIcons } from '../../../scripts/build/prepare-android-application-icons.mts'
import { prepareIOSApplicationIcons } from '../../../scripts/build/prepare-ios-application-icons.mts'

const roots: string[] = []
afterEach(() => {
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture() {
  vi.stubEnv('GUGU_APPLICATION_ICONS_SHA256', undefined)
  const root = mkdtempSync(join(tmpdir(), 'packaged-icons-'))
  roots.push(root)
  const source = join(root, 'input')
  const file = join(source, 'application-icons.json')
  const local = join(root, 'apps/desktop/shared')
  mkdirSync(source)
  mkdirSync(local, { recursive: true })
  writeFileSync(join(local, 'application-icons.json'), '{"icons":[]}')
  const catalog = { icons: [{ id: 'sample' }] }
  writeFileSync(file, JSON.stringify(catalog))
  return { root, catalog, source, file, picture: join(source, 'sample.png') }
}

function picture(background: string) {
  return sharp({ create: { width: 1024, height: 1024, channels: 3, background } }).png().toBuffer()
}

it('does not require or use staged inputs without a release fingerprint', async () => {
  const { root, catalog, source, picture: path } = fixture()
  expect(applicationIconInputs(root).ids).toEqual([])
  writeFileSync(path, await picture('blue'))
  const key = stageApplicationIcons(root, source)
  expect(key).toMatch(/^[a-f0-9]{64}$/)
  expect(stageApplicationIcons(root, source, key)).toBe(key)
  expect(applicationIconInputs(root).ids).toEqual([])
  vi.stubEnv('GUGU_APPLICATION_ICONS_SHA256', key)
  expect(releaseIconInputs(root)?.catalog).toEqual(catalog)
  expect(await prepareApplicationIcons(root)).toEqual(['sample'])
  expect(readdirSync(join(root, '.local/application-icons'))).toEqual(['sample.png'])
  vi.stubEnv('GUGU_APPLICATION_ICONS_SHA256', undefined)
  expect(await prepareApplicationIcons(root)).toEqual([])
  expect(readdirSync(join(root, '.local/application-icons'))).toEqual([])
})

it('binds the inventory and the artwork to the digest and rechecks them at packaging', async () => {
  const { root, catalog, source, file, picture: path } = fixture()
  writeFileSync(path, await picture('red'))
  const first = stageApplicationIcons(root, source)
  writeFileSync(path, await picture('blue'))
  expect(() => stageApplicationIcons(root, source, first)).toThrow()
  const next = stageApplicationIcons(root, source)
  expect(next).not.toBe(first)
  writeFileSync(file, JSON.stringify({ ...catalog, servers: { 'https://two.example.invalid': 'sample' } }))
  expect(() => stageApplicationIcons(root, source)).toThrow(/only an application icon list/)
  vi.stubEnv('GUGU_APPLICATION_ICONS_SHA256', first)
  const staged = releaseIconInputs(root)!
  writeFileSync(join(staged.images, 'sample.png'), readFileSync(path))
  await expect(prepareApplicationIcons(root)).rejects.toThrow(/fingerprint/)
})

it('rejects missing, invalid and malformed inputs when staging is explicitly requested', async () => {
  const { root, source, file, picture: path } = fixture()
  expect(() => stageApplicationIcons(root, join(source, 'missing'))).toThrow()
  expect(() => stageApplicationIcons(root, source)).toThrow()
  writeFileSync(path, 'not a picture')
  expect(() => stageApplicationIcons(root, source)).toThrow()
  writeFileSync(path, (await picture('red')).subarray(0, -3))
  expect(() => stageApplicationIcons(root, source)).toThrow()
  for (const invalid of ['', '[]', '{}', '{"icons":null}']) {
    writeFileSync(file, invalid)
    expect(() => stageApplicationIcons(root, source)).toThrow()
  }
  for (const key of ['', 'foo', '0'.repeat(64)]) {
    expect(() => releaseIconInputs(root, key)).toThrow()
  }
})

it('uses the verified release pixels even if both phone builds find a different cached image under the same id', async () => {
  const { root, source, picture: path } = fixture()
  writeFileSync(path, await picture('red'))
  const first = stageApplicationIcons(root, source)
  writeFileSync(path, await picture('blue'))
  const second = stageApplicationIcons(root, source)
  vi.stubEnv('GUGU_APPLICATION_ICONS_SHA256', first)
  await prepareApplicationIcons(root)
  vi.stubEnv('GUGU_APPLICATION_ICONS_SHA256', second)
  await prepareAndroidApplicationIcons(root, join(root, 'android/AndroidManifest.xml'), join(root, 'android/res'))
  await prepareIOSApplicationIcons(root)
  const ios = 'apps/mobile/ios/App/GeneratedApplicationIcons/AlternateIcons.xcassets/GuguIcon-sample.appiconset/GuguIcon-sample.png'
  const android = 'android/res/mipmap-xxxhdpi/gugu_channel_sample.png'
  for (const file of [ios, android]) {
    const pixel = await sharp(join(root, file)).resize(1, 1).raw().toBuffer()
    expect(pixel.subarray(0, 3).toString('hex')).toBe('0000ff')
  }
})

it('refuses invalid PNG scanline filters even if the chunk CRC is correct', async () => {
  const { root, source, picture: path } = fixture()
  const valid = await picture('red')
  const lines = Buffer.alloc((1 + 3 * 1024) * 1024)
  lines[0] = 5
  const encoded = deflateSync(lines)
  const chunk = Buffer.alloc(12 + encoded.length)
  chunk.writeUInt32BE(encoded.length)
  chunk.write('IDAT', 4)
  encoded.copy(chunk, 8)
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4)
  writeFileSync(path, Buffer.concat([valid.subarray(0, 33), chunk, valid.subarray(-12)]))
  expect(() => stageApplicationIcons(root, source)).toThrow(/filter/)
})

it('accepts optional ancillary metadata but rejects repeated headers, premature end and unknown critical chunks', async () => {
  const { source, picture: path, root } = fixture()
  const valid = await picture('blue')
  function insert(chunk: Buffer) {
    writeFileSync(path, Buffer.concat([valid.subarray(0, 33), chunk, valid.subarray(33)]))
    return stageApplicationIcons(root, source)
  }
  function chunk(type: string, bytes = Buffer.alloc(0)) {
    const buffer = Buffer.alloc(bytes.length + 12)
    buffer.writeUInt32BE(bytes.length)
    buffer.write(type, 4)
    bytes.copy(buffer, 8)
    buffer.writeUInt32BE(crc32(buffer.subarray(4, -4)), buffer.length - 4)
    return buffer
  }
  expect(insert(chunk('tEXt', Buffer.from('Title\0Sample')))).toMatch(/^[a-f0-9]{64}$/)
  for (const invalid of [valid.subarray(8, 33), chunk('IEND'), chunk('QXYZ')]) {
    expect(() => insert(invalid)).toThrow(/Unexpected PNG chunk/)
  }
})

it('runs the pre-install CLI through a symlinked checkout instead of exiting without a digest', async () => {
  const { root, source, picture: path } = fixture()
  writeFileSync(path, await picture('blue'))
  const checkout = join(root, 'checkout')
  const build = join(checkout, 'scripts/build')
  mkdirSync(build, { recursive: true })
  for (const file of ['application-icon-catalog.mts', 'stage-application-icons.mts']) {
    copyFileSync(new URL('../../../scripts/build/' + file, import.meta.url), join(build, file))
  }
  const linked = join(root, 'linked')
  symlinkSync(checkout, linked, 'junction')
  const entry = join(linked, 'scripts/build/stage-application-icons.mts')
  const digest = execFileSync(process.execPath, [entry, source], { encoding: 'utf8' }).trim()
  expect(digest).toMatch(/^[a-f0-9]{64}$/)
  expect(releaseIconInputs(checkout, digest)?.ids).toEqual(['sample'])
})

it('pins an explicitly empty catalog and clears the previous artwork while rejecting a missing file', async () => {
  const { root, source, file, picture: path } = fixture()
  writeFileSync(path, await picture('red'))
  const first = stageApplicationIcons(root, source)
  vi.stubEnv('GUGU_APPLICATION_ICONS_SHA256', first)
  expect(await prepareApplicationIcons(root)).toEqual(['sample'])
  vi.stubEnv('GUGU_APPLICATION_ICONS_SHA256', undefined)
  rmSync(file)
  expect(() => stageApplicationIcons(root, source)).toThrow()
  writeFileSync(file, '{"icons":[]}')
  expect(() => stageApplicationIcons(root, source, first)).toThrow(/mismatch/)
  const empty = stageApplicationIcons(root, source)
  expect(empty).toMatch(/^[a-f0-9]{64}$/)
  expect(empty).not.toBe(first)
  expect(stageApplicationIcons(root, source, empty)).toBe(empty)
  vi.stubEnv('GUGU_APPLICATION_ICONS_SHA256', empty)
  expect(releaseIconInputs(root)?.catalog).toEqual({ icons: [] })
  expect(await prepareApplicationIcons(root)).toEqual([])
  expect(readdirSync(join(root, '.local/application-icons'))).toEqual([])
  expect(readdirSync(join(root, '.local/application-icon-input', empty))).toEqual(['application-icons.json'])
})

it('reports the staging failure without the source path or server contents', () => {
  const { root, source, file } = fixture()
  const script = join(import.meta.dirname, '../../../scripts/build/stage-application-icons.mts')
  function failure() {
    const result = spawnSync(process.execPath, [script, source], { encoding: 'utf8' })
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).not.toContain(root)
    expect(result.stderr).not.toContain('private.example.invalid')
    return result.stderr
  }
  expect(failure()).toContain('ENOENT')
  writeFileSync(file, 'private.example.invalid')
  expect(failure()).toContain('syntax')
  writeFileSync(file, 'null')
  expect(failure()).toContain('Expected only an application icon list')
  writeFileSync(file, '{"icons":[],"servers":{"https://private.example.invalid":"a"}}')
  expect(failure()).toContain('Expected only an application icon list')
})

it('rejects an image larger than 200 KiB before staging', () => {
  const { root, source, picture: file } = fixture()
  writeFileSync(file, Buffer.alloc(204801))
  expect(() => stageApplicationIcons(root, source)).toThrow(/200 KiB/)
})
