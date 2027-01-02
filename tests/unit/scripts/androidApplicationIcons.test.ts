import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { test } from 'vitest'
import { prepareAndroidApplicationIcons } from '../../../scripts/build/prepare-android-application-icons.mts'

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'gugu-android-icons-'))
  const shared = path.join(root, 'apps/desktop/shared')
  const images = path.join(root, '.local/application-icons')
  const manifest = path.join(root, 'out/AndroidManifest.xml')
  const res = path.join(root, 'out/res')
  mkdirSync(shared, { recursive: true })
  return {
    res,
    async generate(...ids: string[]) {
      writeFileSync(path.join(shared, 'application-icons.json'), JSON.stringify({
        icons: ids.map(id => ({ id })),
      }))
      await prepareAndroidApplicationIcons(root, manifest, res)
      return readFileSync(manifest, 'utf8')
    },
    async image(id: string, channels: 3 | 4 = 3, alpha = 1) {
      mkdirSync(images, { recursive: true })
      await sharp({ create: { width: 1024, height: 1024, channels, background: { r: 31, g: 41, b: 51, alpha } } })
        .png().toFile(path.join(images, id + '.png'))
    },
    close: () => rmSync(root, { recursive: true, force: true }),
  }
}

test('the stock launcher survives both a fresh empty catalog and an upgrade back to one', async () => {
  const f = fixture()
  try {
    const stock = await f.generate()
    assert.match(stock, /<activity android:name="app\.gugu\.chat\.MainActivity">.*android\.intent\.category\.LAUNCHER/s)
    assert.doesNotMatch(stock, /activity-alias|Icon_|receiver/)
    await f.image('alpha')
    await f.image('beta2')
    const branded = await f.generate('alpha', 'beta2')
    assert.equal(branded.match(/android\.intent\.category\.LAUNCHER/g)?.length, 3)
    assert.equal(branded.match(/android:enabled="true"/g)?.length, 1)
    assert.match(branded, /Icon_default_[a-f0-9]{16}"[^>]+android:enabled="true"[^>]+@mipmap\/ic_launcher"/)
    assert.match(branded, /android\.intent\.action\.MY_PACKAGE_REPLACED/)
    assert.ok(branded.indexOf('<activity ') < branded.indexOf('<activity-alias '))
    for (const id of ['alpha', 'beta2']) {
      const entry = branded.split('Icon_' + id + '_')[1]?.split('>')[0] ?? ''
      assert.match(entry, /android:targetActivity="app\.gugu\.chat\.LauncherActivity"/)
      assert.match(entry, /android:enabled="false"/)
      const name = 'gugu_channel_' + id
      assert.ok(entry.includes('android:icon="@mipmap/' + name + '"'))
      assert.ok(entry.includes('android:roundIcon="@mipmap/' + name + '_round"'))
      for (const suffix of ['', '_round']) {
        const asset = name + suffix
        assert.equal((await sharp(path.join(f.res, 'mipmap-xxxhdpi', asset + '.png')).metadata()).width, 192)
        assert.ok(readFileSync(path.join(f.res, 'mipmap-anydpi-v26', asset + '.xml'), 'utf8').includes('@drawable/' + name))
      }
      assert.equal((await sharp(path.join(f.res, 'drawable-xxxhdpi', name + '.png')).metadata()).width, 432)
    }
    const names = (xml: string) => [...xml.matchAll(/Icon_[a-z0-9]+_[a-f0-9]{16}/g)].map(m => m[0]).sort()
    const both = names(branded)
    assert.equal(both.length, 3)
    assert.deepEqual(names(await f.generate('beta2', 'alpha')), both)
    const reduced = await f.generate('beta2')
    assert.equal(names(reduced).length, 2)
    assert.ok(names(reduced).every(name => !both.includes(name)))
    assert.doesNotMatch(reduced, /alpha/)
    assert.equal(existsSync(path.join(f.res, 'mipmap-xxxhdpi/gugu_channel_alpha.png')), false)
    assert.equal(await f.generate(), stock)
    assert.equal(existsSync(path.join(f.res, 'drawable-xxxhdpi/gugu_channel_beta2.png')), false)
    assert.equal(existsSync(path.join(f.res, 'mipmap-anydpi-v26/gugu_channel_beta2_round.xml')), false)
  } finally { f.close() }
})

test('only validated packaged ids can become launcher components', async () => {
  const f = fixture()
  try {
    for (const id of ['auto', 'default', '', '../alpha', 'Bad', '0', 'a'.repeat(33)]) {
      await assert.rejects(f.generate(id), /Invalid or duplicate/)
    }
    await assert.rejects(f.generate('alpha', 'alpha'), /Invalid or duplicate/)
    await assert.rejects(f.generate('absent'), /absent/)
    // An alpha channel is refused even when every pixel is opaque, as on desktop.
    for (const [id, alpha] of [['translucent', 0.5], ['solid', 1]] as const) {
      await f.image(id, 4, alpha)
      await assert.rejects(f.generate(id), /without an alpha channel/)
    }
  } finally { f.close() }
})
