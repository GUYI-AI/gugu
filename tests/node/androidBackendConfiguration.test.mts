import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { writeAndroidBackend } from '../../scripts/build/prepare-android-backend.mts'

const anon = `header.${Buffer.from(JSON.stringify({ role: 'anon' })).toString('base64url')}.signature`
const environment = { VITE_SUPABASE_URL: 'https://fixture.invalid', VITE_SUPABASE_ANON_KEY: anon }
test('Android packages only the same validated renderer public backend and deletes stale output on failure', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'gugu-android-backend-'))
  const output = path.join(root, 'apps/mobile/android/app/build/generated/account-closure-backend/assets/GuguBackend.json')
  try {
    writeAndroidBackend(root, { ...environment, SUPABASE_SERVICE_ROLE_KEY: 'must-not-ship', REFRESH_TOKEN: 'must-not-ship' })
    assert.deepEqual(JSON.parse(readFileSync(output, 'utf8')), { version: 1, supabaseUrl: environment.VITE_SUPABASE_URL, anonKey: anon })
    assert.throws(() => writeAndroidBackend(root, { ...environment, GUGU_SUPABASE_URL: 'https://other.invalid' }))
    assert.equal(existsSync(output), false)
    assert.throws(() => writeAndroidBackend(root, { ...environment, VITE_SUPABASE_ANON_KEY: 'header.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.signature' }))
    assert.equal(existsSync(output), false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('only an explicit local Android debug build can package local HTTP', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'gugu-android-local-'))
  const base = path.join(root, 'apps/mobile/android/app/build/generated/account-closure-backend')
  const debug = path.join(base, 'assets/GuguBackend.json')
  const release = path.join(base, 'release/assets/GuguBackend.json')
  const local = { ...environment, GUGU_DB_TARGET: 'local', GUGU_ANDROID_ALLOW_LOCAL_HTTP: '1' }
  const config = { ...local, VITE_SUPABASE_URL: 'http://127.0.0.1:18000' }
  try {
    for (const host of ['127.0.0.1', 'localhost', '[::1]', '10.0.2.2']) {
      const url = 'http://' + host + ':18000'
      writeAndroidBackend(root, { ...local, VITE_SUPABASE_URL: url })
      assert.deepEqual(JSON.parse(readFileSync(debug, 'utf8')), { version: 1, supabaseUrl: url, anonKey: anon })
    }
    writeAndroidBackend(root, environment, 'release')
    assert.equal(JSON.parse(readFileSync(release, 'utf8')).supabaseUrl, environment.VITE_SUPABASE_URL)
    assert.throws(() => writeAndroidBackend(root, config, 'release'), /Android.*HTTPS.*HTTP/)
    assert.equal(existsSync(release), false)
    assert.equal(existsSync(debug), true)
    for (const overrides of [
      { GUGU_ANDROID_ALLOW_LOCAL_HTTP: undefined }, { GUGU_ANDROID_ALLOW_LOCAL_HTTP: 'true' },
      { GUGU_DB_TARGET: undefined }, { GUGU_DB_TARGET: 'shared-test' }, { GUGU_BUILD_DISTRIBUTION: 'published' },
      { VITE_SUPABASE_URL: 'http://localhost.example.org' }, { VITE_SUPABASE_URL: 'http://10.0.2.2.example.org' },
      { VITE_SUPABASE_URL: 'http://192.168.1.2' }, { VITE_SUPABASE_URL: 'http://example.org' },
    ]) {
      assert.throws(() => writeAndroidBackend(root, { ...config, ...overrides }), /Android.*HTTPS.*HTTP/)
      assert.equal(existsSync(debug), false)
    }
    for (const url of ['http://user:private@localhost', 'http://localhost?private', 'http://localhost#private', 'http://[private']) {
      assert.throws(() => writeAndroidBackend(root, { ...config, VITE_SUPABASE_URL: url }),
        (error: Error) => error.message.includes('Android') && !/private|iOS/.test(error.message))
    }
    for (const role of ['authenticated', 'service_role']) {
      const key = 'header.' + Buffer.from(JSON.stringify({ role })).toString('base64url') + '.signature'
      assert.throws(() => writeAndroidBackend(root, { ...config, VITE_SUPABASE_ANON_KEY: key }), /Android/)
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})
