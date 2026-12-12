import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const fixtures = fileURLToPath(new URL('./fixtures/one-logger/', import.meta.url))
const files = ['gugu-main', 'gugu-task']
let profile: string

beforeEach(() => {
  profile = mkdtempSync(join(tmpdir(), 'one-logger-'))
})

afterEach(() => {
  rmSync(profile, { recursive: true, force: true })
})

function run(fixture: string, mode?: string) {
  const env = { ...process.env }
  delete env.GUGU_LOG_DIR
  delete env.GUGU_SESSION_LOG_FILE
  delete env.EMDASH_LOG_FILE
  const result = spawnSync(process.execPath, ['--import', 'tsx', join(fixtures, fixture), ...(mode ? [mode] : [])], {
    encoding: 'utf8',
    env: {
      ...env,
      GUGU_HOME: join(profile, 'home'),
      GUGU_USER_DATA_DIR: profile,
      GUGU_TASK_HOST_USER_DATA: profile,
      LOGGER_FIXTURE_TMP: profile,
      GUGU_LOG_STDOUT: '0',
      GUGU_LOG_LEVEL: 'debug',
      GUGU_SESSION_LOG_LEVEL: 'debug',
    },
  })
  expect(result.error).toBeUndefined()
  return result
}

function read(...path: string[]): string {
  return readFileSync(join(profile, 'logs', ...path), 'utf8')
}

function mainHistory(...directory: string[]): string {
  return readdirSync(join(profile, 'logs', ...directory))
    .filter((name) => /^gugu-main\.log(?:\.[1-5])?$/.test(name))
    .map((name) => read(...directory, name))
    .join('')
}

describe('main-process log files', () => {
  it('matches the existing file formats with the agreed redaction changes', () => {
    const result = run('emit-golden.mts')
    expect(result.status, result.stderr).toBe(0)
    const output = result.stdout.slice(result.stdout.indexOf('=== gugu-main.log\n'))
    const expected = files.map((file) => (
      `=== ${file}.log\n${readFileSync(join(fixtures, 'after', `${file}.ndjson`), 'utf8')}`
    )).join('')
    expect(output).toBe(expected)
  })

  it('redacts credential values of every type while preserving explicit numeric counts', () => {
    const result = run('write-logs.mts', 'redaction')
    expect(result.status, result.stderr).toBe(0)
    const masked = expect.stringMatching(/^(?:«redacted»|\[REDACTED\])$/)
    for (const file of files) {
      expect(JSON.parse(read(`${file}.log`).trim())).toMatchObject({
        password: masked, pin: masked, otp: masked, secret: masked,
        inputTokens: 5000, output_tokens: 27, retry_count: 3, tokenCount: 7,
        passwordTokens: masked, passwd_count: masked, passphraseCount: masked, secret_count: masked,
        'private keyCount': masked, devicePINCount: masked, otp_count: masked, pintokens: masked,
        accessTokens: masked, authTokens: masked, signatureValid: masked, mapping: 18,
      })
    }
  })

  it('redacts authorization credentials in standalone log messages', () => {
    const result = run('write-logs.mts', 'authorization')
    expect(result.status, result.stderr).toBe(0)
    for (const file of files) {
      const messages = read(`${file}.log`).trimEnd().split('\n').map(line => JSON.parse(line).msg)
      expect(messages).toEqual([
        'authorization: Basic [REDACTED]',
        'Authorization: Bearer «token»',
        'Authorization: Digest [REDACTED]',
        'authorization: [REDACTED]',
      ])
    }
  })

  it('keeps early logs, adopts legacy backups, follows owners, and rotates both file types', () => {
    const result = run('write-logs.mts', 'account')
    expect(result.status, result.stderr).toBe(0)
    expect(existsSync(join(profile, 'before-user-data'))).toBe(false)
    // Pointer lines carry absolute paths. Under a long temporary root they
    // can rotate the intentionally small main log before these assertions.
    const anonymousMain = mainHistory()
    const accountMain = mainHistory('users', 'owner-a')
    expect(anonymousMain).toContain('early main')
    expect(anonymousMain).toContain('anonymous main')
    expect(anonymousMain).toContain('"to":')
    expect(accountMain).toContain('account main')
    expect(accountMain).toContain('"from":')
    expect(read('gugu-task.log')).toContain('"msg":"legacy"')
    expect(read('gugu-task.log.1')).toContain('"msg":"legacy backup"')
    expect(read('gugu-task.log')).toContain('early task')
    expect(read('gugu-task.log')).toContain('anonymous task')
    expect(read('gugu-task.log')).toContain('Bearer\\n«token»')
    expect(read('gugu-task.log')).toContain('"to":')
    const oldTask = read('users', 'owner-a', 'gugu-task.log.external')
    expect(oldTask).toContain('account task')
    expect(oldTask).toContain('"from":')
    expect(oldTask).not.toContain('task after external rotation')
    expect(read('users', 'owner-a', 'gugu-task.log')).toContain('task after external rotation')
    const rotation = join(profile, 'logs', 'users', 'rotation')
    for (const file of files) {
      const kept = readdirSync(rotation).filter((entry) => entry.startsWith(file))
      expect(kept.sort()).toEqual(['', '.1', '.2', '.3', '.4', '.5'].map((suffix) => `${file}.log${suffix}`))
      expect(read('users', 'rotation', `${file}.log`)).toContain('"index":6')
    }
    expect(statSync(join(rotation, 'gugu-main.log.1')).size).toBeLessThanOrEqual(1024)
    expect(statSync(join(rotation, 'gugu-task.log.1')).size).toBe(5 * 1024 * 1024 - 8)
  })

  it('writes only the task file in the headless host and retains the root buffer limit', () => {
    const result = run('write-logs.mts', 'headless')
    expect(result.status, result.stderr).toBe(0)
    expect(result.stderr).toContain('262144')
    expect(readdirSync(join(profile, 'logs'))).toEqual(['gugu-task.log'])
    expect(read('gugu-task.log')).toContain('windowless task')
  })

  it('leaves the default task log alone when exiting before userData is set', () => {
    const result = run('write-logs.mts', 'before-user-data-exit')
    expect(result.status, result.stderr).toBe(0)
    expect(existsSync(join(profile, 'before-user-data'))).toBe(false)
  })

  it.each([
    ['exit', 0, null],
    ['handled-crash', 1, null],
    ['uncaught', 1, null],
    ...(process.platform === 'win32' ? [] : [
      ['handled-term', 143, null],
      ['term', null, 'SIGTERM'],
      ['kill', null, 'SIGKILL'],
    ] as const),
  ] as const)('writes every attached line before %s', (mode, status, signal) => {
    const result = run('write-logs.mts', mode)
    expect(result.status, result.stderr).toBe(status)
    expect(result.signal).toBe(signal)
    for (const file of files) {
      const lines = read(`${file}.log`).trimEnd().split('\n')
      expect(lines).toHaveLength(32)
      expect(lines[31]).toContain('"index":31')
    }
  })
})
