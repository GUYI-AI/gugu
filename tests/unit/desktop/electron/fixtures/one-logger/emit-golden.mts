// Writes one fixed set of log calls through both main-process log files and prints what reached disk, normalized
// (time and pid only). Run with `node --import tsx emit-golden.mts`. The golden files next to it were produced by this
// script: `before/` on the code that had two loggers, `after/` on the code that has one. oneLogger.test.ts compares.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repo = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../../../..')
const dir = mkdtempSync(join(process.env.LOGGER_FIXTURE_TMP ?? tmpdir(), 'one-logger-golden-'))
process.env.GUGU_SESSION_LOG_FILE = join(dir, 'gugu-task.log')
delete process.env.GUGU_SESSION_LOG_LEVEL
delete process.env.EMDASH_LOG_LEVEL
delete process.env.LOG_LEVEL
delete process.env.GUGU_LOG_DIR

const root = await import(pathToFileURL(join(repo, 'apps/desktop/electron/lib/logger.ts')).href)
root.initLogging({ dir, stdout: false, level: 'debug' })
const { log } = await import(pathToFileURL(join(repo, 'apps/desktop/electron/session/main/lib/logger.ts')).href)
const { flushLogWrites } = await import(pathToFileURL(join(repo, 'apps/desktop/electron/session/main/lib/file-logger.ts')).href)

const pem = ['-----BEGIN RSA PRIVATE KEY-----', 'MIIEowIBAAKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0tRgeLezV6ffAt0gun', '-----END RSA PRIVATE KEY-----'].join('\n')
const cert = ['-----BEGIN CERTIFICATE-----', 'MIIDdzCCAl+gAwIBAgIEAgAAuTANBgkqhkiG9w0BAQUFADBaMQswCQYDVQQGEwJJ', '-----END CERTIFICATE-----'].join('\n')
const err = new Error('failed with sk-abcdefghijklmnop1234 at /Users/alice/x')
err.stack = 'Error: failed with sk-abcdefghijklmnop1234 at /Users/alice/x\n    at run (/Users/alice/app/main.js:10:5)'

/** [message, fields]: each goes once through each file. */
const cases: Array<[string, Record<string, unknown> | undefined]> = [
  ['plain line', { count: 3, ok: true }],
  ['token counts', { inputTokens: 1200, maxTokens: 4096, tokenCount: 5, signatureValid: true, usage: { output_tokens: 7 } }],
  ['string values under secret-ish names', { githubToken: 'abcdEFGH12345678', apiKey: 'k-1234567890', password: 'hunter2hunter2', credentialSource: 'keychain', signature: 'deadbeefcafe' }],
  ['nested secret object', { credentials: { user: 'bob', pass: 'pw123456789' } }],
  ['exact session names', { token: 'tok-value-123456', nested: { password: 'x', depth: { secret: 'deep-secret-value' } }, accessToken: 'abc', apiKey: 5 }],
  ['null and undefined under secret names', { token: null, refreshToken: undefined, sessionId: 'b6c1f0de-2b4a-4c8e-9a51-0d2f0c7e1a11' }],
  ['auth failed for https://user:pa55word@git.example.com/repo.git with Bearer abcdefghijklmnop', undefined],
  ['jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c here', undefined],
  ['key sk-abcdefghijklmnopqrstuvwxyz012345 and sk-ant-abcdefghijklmnopqrstuvwxyz', undefined],
  [`gh ghp_${'a'.repeat(36)} ghr_${'b'.repeat(36)} github_pat_${'c'.repeat(30)}`, undefined],
  ['vendors glpat-abcdefghijklmnopqrst npm_abcdefghijklmnopqrstuvwxyz0123456789 sk_live_abcdefghijklmnopqrstu xoxb-1234567890-abcdefghijkl AKIAABCDEFGHIJKLMNOP', undefined],
  ['request headers Cookie: sid=abc; theme=dark', undefined],
  [`private key ${pem}`, undefined],
  [`certificate ${cert}`, undefined],
  ['spawn', { argv: ['gh', 'auth', 'login', '--with-token', 'ghx_notatoken_value', '--key', '/Users/alice/.ssh/id'] }],
  ['user alice@example.com at 192.168.1.20 from /Users/alice/project mac 00:1A:2B:3C:4D:5E ipv6 fe80::1:2:3 clock 01:44:02 version 1.2.3.4 port 127.0.0.1:5173', undefined],
  ['retry with token=abc123def456 and password: s3cr3tp@ss', undefined],
  ['authorization: Basic dXNlcjpwYXNz passphrase=open-sesame-123', undefined],
  ['Authorization: Bearer abcdefghijklmnopqrstu', undefined],
  ['payload {"token":"abcdefgh12345678","n":1}', undefined],
  ['git clone git@github.com:org/repo.git', undefined],
  ['error object', { err }],
  ['home paths C:\\Users\\alice\\app and /home/alice/app', undefined],
]

const main = root.createLogger('golden')
for (const [msg, fields] of cases) {
  if (fields) main.info(fields, msg)
  else main.info(msg)
  if (fields) log.warn(msg, fields)
  else log.warn(msg)
}
await flushLogWrites()

const normalize = (line: string) => line
  .replace(/"time":\d+/, '"time":0')
  .replace(/"time":"[^"]+"/, '"time":"T"')
  .replace(/"pid":\d+/, '"pid":0')
for (const name of ['gugu-main.log', 'gugu-task.log']) {
  process.stdout.write(`=== ${name}\n`)
  for (const line of readFileSync(join(dir, name), 'utf8').split('\n').filter(Boolean)) process.stdout.write(`${normalize(line)}\n`)
}
// Windows does not always let a process remove an open log file. The caller
// can remove this directory after the subprocess exits.
if (!process.env.LOGGER_FIXTURE_TMP) rmSync(dir, { recursive: true, force: true })
