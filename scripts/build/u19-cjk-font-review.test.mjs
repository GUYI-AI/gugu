import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { applyU19CjkReview, readU19CjkReviewMode } from './u19-cjk-font-review.mts'

const entry = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"></head><body><div id="root"></div></body></html>'
const assets = join(dirname(fileURLToPath(import.meta.url)), 'u19-cjk-font')

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'u19-cjk-review-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dist = join(root, 'dist')
  mkdirSync(dist)
  for (const path of ['index.html', 'session-embedded.html']) writeFileSync(join(dist, path), entry)
  return dist
}

test('ordinary output is unchanged and production/Beta desktop cannot enable the trial', t => {
  const dist = fixture(t)
  assert.equal(readU19CjkReviewMode({ GUGU_TIER: 'production' }), null)
  applyU19CjkReview(dist, assets, null)
  assert.equal(readFileSync(join(dist, 'index.html'), 'utf8'), entry)
  assert.equal(existsSync(join(dist, 'u19-font-review')), false)
  for (const tier of ['production', 'beta', undefined]) {
    assert.throws(() => readU19CjkReviewMode({ GUGU_TIER: tier, GUGU_U19_CJK_FONT: 'font' }), /acceptance tier/)
  }
  assert.equal(readU19CjkReviewMode({ GUGU_TIER: 'acceptance-u19', GUGU_U19_CJK_FONT: 'control' }), 'control')
  assert.throws(() => readU19CjkReviewMode({ GUGU_TARGET: 'web', GUGU_TIER: 'production', GUGU_U19_CJK_FONT: 'font' }), /not production/)
  assert.equal(readU19CjkReviewMode({ GUGU_TARGET: 'web', GUGU_TIER: 'beta', GUGU_U19_CJK_FONT: 'font' }), 'font')
})

test('baseline includes the same paint probe but no font or global marker', t => {
  const dist = fixture(t)
  applyU19CjkReview(dist, assets, 'control')
  for (const path of ['index.html', 'session-embedded.html']) {
    const html = readFileSync(join(dist, path), 'utf8')
    assert.match(html, /review-paint\.js/)
    assert.doesNotMatch(html, /data-u19-font-review|font-face\.css/)
  }
  assert.deepEqual(readdirSync(join(dist, 'u19-font-review')), ['review-paint.js'])
})

test('font trial stages both entries, all shards and notices; a second staging is rejected', t => {
  const dist = fixture(t)
  applyU19CjkReview(dist, assets, 'font')
  for (const path of ['index.html', 'session-embedded.html']) {
    const html = readFileSync(join(dist, path), 'utf8')
    assert.match(html, /data-u19-font-review/)
    assert.match(html, /gugu-hans\.font-face\.css/)
    assert.match(html, /review-paint\.js/)
  }
  const font = join(dist, 'u19-font-review')
  for (const file of ['common', 'rare', 'extended']) assert.equal(existsSync(join(font, `gugu-hans-${file}.woff2`)), true)
  assert.equal(existsSync(join(font, 'gugu-hans.OFL.txt')), true)
  assert.equal(existsSync(join(font, 'gugu-hans-extended.OFL.txt')), true)
  assert.throws(() => applyU19CjkReview(dist, assets, 'font'), /fresh renderer entry/)
})
