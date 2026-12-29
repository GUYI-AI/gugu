// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, expect, it, vi } from 'vitest'
import { applicationIconInputs, releaseIconInputs } from '../../../scripts/build/application-icon-catalog.mts'
import { prepareApplicationIcons } from '../../../scripts/build/application-icons.mts'
import { stageApplicationIcons } from '../../../scripts/build/stage-application-icons.mts'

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
  writeFileSync(join(local, 'application-icons.json'), '{"icons":[],"servers":{}}')
  const catalog = { icons: [{ id: 'sample' }], servers: { 'https://one.example.invalid': 'sample' } }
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

it('binds both the origin map and the artwork to the digest and rechecks them at packaging', async () => {
  const { root, catalog, source, file, picture: path } = fixture()
  writeFileSync(path, await picture('red'))
  const first = stageApplicationIcons(root, source)
  writeFileSync(path, await picture('blue'))
  expect(() => stageApplicationIcons(root, source, first)).toThrow()
  const next = stageApplicationIcons(root, source)
  expect(next).not.toBe(first)
  writeFileSync(file, JSON.stringify({ ...catalog, servers: { 'https://two.example.invalid': 'sample' } }))
  expect(stageApplicationIcons(root, source)).not.toBe(next)
  vi.stubEnv('GUGU_APPLICATION_ICONS_SHA256', first)
  const staged = releaseIconInputs(root)!
  writeFileSync(join(staged.images, 'sample.png'), readFileSync(path))
  await expect(prepareApplicationIcons(root)).rejects.toThrow(/fingerprint/)
})

it('rejects missing, invalid and empty inputs when staging is explicitly requested', async () => {
  const { root, source, file, picture: path } = fixture()
  expect(() => stageApplicationIcons(root, join(source, 'missing'))).toThrow()
  expect(() => stageApplicationIcons(root, source)).toThrow()
  writeFileSync(path, 'not a picture')
  expect(() => stageApplicationIcons(root, source)).toThrow()
  writeFileSync(path, (await picture('red')).subarray(0, -3))
  expect(() => stageApplicationIcons(root, source)).toThrow()
  writeFileSync(file, '{"icons":[],"servers":{}}')
  expect(() => stageApplicationIcons(root, source)).toThrow()
  for (const key of ['', 'foo', '0'.repeat(64)]) {
    expect(() => releaseIconInputs(root, key)).toThrow()
  }
})
