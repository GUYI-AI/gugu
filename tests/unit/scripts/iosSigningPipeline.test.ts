import assert from 'node:assert/strict'
import { test, vi } from 'vitest'
// @ts-expect-error The script has no type declarations.
import { versionSettings, exportOptions, deviceSigningConfig, deviceSigningArguments, runUploadSteps } from '../../../scripts/build/ios-signing/pipeline.mjs'
test('Apple build-number limits reject timestamp and prerelease versions', () => {
  for (const build of ['202611150001', '0', '1.100', '1.1.100', '1.2.3.4', '01']) assert.throws(() => versionSettings('1.2.3', build))
  assert.throws(() => versionSettings('1.2.3-beta', '1'))
  assert.deepEqual(versionSettings('1.2.3', '9999.99.99'), ['MARKETING_VERSION=1.2.3', 'CURRENT_PROJECT_VERSION=9999.99.99'])
})
test('manual export pins identity and profile without automatic version changes', () => {
  const options = exportOptions('TEAM', 'example.app', 'PROFILE', 'FINGERPRINT')
  assert.deepEqual(options.provisioningProfiles, { 'example.app': 'PROFILE' })
  assert.equal(options.signingStyle, 'manual')
  assert.equal(options.signingCertificate, 'FINGERPRINT')
  assert.equal(options.manageAppVersionAndBuildNumber, false)
  assert.equal(options.destination, 'export')
})
test('device archive scopes the profile to App instead of Swift package targets', () => {
  const config = deviceSigningConfig('App Store Distribution')
  const settings = Object.fromEntries(config.trim().split('\n').map((line: string) => line.split(/\s*=\s*/)))
  const profileFor = (target: string) => settings.PROVISIONING_PROFILE_SPECIFIER
    .replace('$(TARGET_NAME)', target)
    .replace(/\$\(([^()]+)\)/g, (_: string, name: string) => settings[name] ?? '')
  assert.equal(profileFor('App'), 'App Store Distribution')
  for (const target of ['ClipboardPlugin', 'CapApp-SPM', 'AppPlugin', 'LocalNotificationsPlugin']) assert.equal(profileFor(target), '')
  const args = deviceSigningArguments('TEAM', 'example.app', 'IDENTITY', '/private/sign.keychain-db', '/private/Signing.xcconfig')
  assert.deepEqual(args.slice(0, 2), ['-xcconfig', '/private/Signing.xcconfig'])
  assert.equal(args.some((arg: string) => arg.startsWith('PROVISIONING_PROFILE_SPECIFIER=')), false)
})
test('profile configuration rejects line and variable injection', () => {
  for (const value of ['', 'profile\nCODE_SIGNING_ALLOWED=NO', 'profile\rOTHER=1', '$(OTHER)', 'a//comment', 'a"b', 'a\\b', 'a\0b']) assert.throws(() => deviceSigningConfig(value))
  assert.match(deviceSigningConfig('12345678-1234-1234-1234-123456789ABC'), /GUGU_PROFILE_App = 12345678-/)
})

test('Beta upload timing separates validation from transfer and omits private arguments', () => {
  const events: string[] = []
  const times: number[] = []
  const log = vi.spyOn(console, 'error').mockImplementation((line: string) => {
    assert.match(line, /^ios-timing /)
    const row = JSON.parse(line.slice('ios-timing '.length))
    assert.deepEqual(Object.keys(row).sort(), ['at', 'elapsedMs', 'event', 'mode'])
    assert.equal(row.mode, 'upload')
    assert.equal(new Date(row.at).toISOString(), row.at)
    assert.ok(Number.isSafeInteger(row.elapsedMs) && row.elapsedMs >= 0)
    times.push(row.elapsedMs)
    events.push(row.event)
  })
  try {
    const run = (stage: string, command: string, args: string[]) => {
      assert.equal(command, '/usr/bin/xcrun')
      const flag = stage === 'validate' ? '--validate-app' : '--upload-package'
      assert.deepEqual(args, ['altool', flag, 'private.ipa', 'private-argument'])
      events.push(stage)
    }
    runUploadSteps(run, 'private.ipa', ['private-argument'], 'beta')
    assert.deepEqual(events, ['validate-start', 'validate', 'validated', 'upload', 'uploaded'])
    assert.deepEqual(times, [...times].sort((a, b) => a - b))
    events.length = 0
    runUploadSteps(run, 'private.ipa', ['private-argument'], 'stable')
    assert.deepEqual(events, ['validate', 'upload'])
    for (const failure of ['validate', 'upload']) {
      events.length = 0
      assert.throws(() => runUploadSteps((stage: string) => {
        if (stage === failure) throw new Error('tool failed')
      }, 'private.ipa', [], 'beta'), /tool failed/)
      assert.deepEqual(events, failure === 'validate' ? ['validate-start'] : ['validate-start', 'validated'])
    }
  } finally {
    log.mockRestore()
  }
})
