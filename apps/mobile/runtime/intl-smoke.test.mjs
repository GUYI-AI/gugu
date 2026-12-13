import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WHATWG_ENCODINGS, checkPhoneEncodings, checkPhoneIntl } from './intl-smoke.mjs'

test('keeps phone date, number, collation and dictionary segmentation in three locales', () => {
  assert.deepEqual(checkPhoneIntl().map((row) => row.locale), ['en-US', 'zh-CN', 'ja-JP'])
})

test('decodes every WHATWG encoding', () => {
  assert.deepEqual(checkPhoneEncodings(), WHATWG_ENCODINGS)
})
