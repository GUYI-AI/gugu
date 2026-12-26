import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { phoneText } from './phone-text.mjs'

const self = fileURLToPath(import.meta.url)

if (process.env.GUGU_PRINT_PHONE_TEXT) console.log(`said:${phoneText().stopped}`)
else test('a host that started before the App sent its language follows the phone', () => {
  const said = (languages) => /said:(.*)/.exec(execFileSync(process.execPath, [self],
    { env: { ...process.env, GUGU_PRINT_PHONE_TEXT: '1', GUGU_SYSTEM_LANGUAGES: languages }, encoding: 'utf8' }))[1]
  assert.equal(said('en-GB,zh-Hans-CN'), 'The phone agent host has stopped')
  assert.equal(said('zh-Hant-TW,en-US'), '手机宿主已停止')
  assert.equal(said('fr-FR,en-US'), 'The phone agent host has stopped')
})
