import { mkdirSync, renameSync, truncateSync, writeFileSync } from 'node:fs'
import Module from 'node:module'
import { join } from 'node:path'

const mode = process.argv[2]
const profile = process.env.GUGU_USER_DATA_DIR
if (!profile) throw new Error('The log probe requires an isolated profile')
const logsDir = join(profile, 'logs')
const taskFile = join(logsDir, 'gugu-task.log')
const main = await import('../../../../../../apps/desktop/electron/lib/logger')

if (mode === 'headless' || mode === 'account' || mode === 'before-user-data-exit') {
  // Like the headless entry point, install the Electron shim before importing
  // the task log adapter. The account probe controls when userData is set.
  const { app: headlessApp } = await import('../../../../../../apps/desktop/electron/session/headless/electron-shim')
  let userData = join(profile, 'before-user-data')
  let appLogsPath = ''
  const electronApp = mode === 'headless' ? headlessApp : {
    getPath: (key: string) => key === 'logs' ? appLogsPath : userData,
    setAppLogsPath: (path: string) => { appLogsPath = path },
  }
  const loader = Module as typeof Module & { _load: (request: string, ...args: unknown[]) => unknown }
  const load = loader._load
  loader._load = function (request: string, ...args: unknown[]) {
    return request === 'electron' ? { app: electronApp } : load.call(this, request, ...args)
  }
  const { log } = await import('../../../../../../apps/desktop/electron/session/main/lib/logger')
  const { flushLogWrites, setLogFileOwner } = await import('../../../../../../apps/desktop/electron/session/main/lib/file-logger')
  loader._load = load

  if (mode === 'before-user-data-exit') {
    log.warn('task before userData selection')
    process.exit(0)
  }

  const root = main.createLogger('fixture')
  if (mode === 'headless') {
    for (let index = 0; index < 600; index += 1) root.warn('x'.repeat(512))
    log.warn('windowless task')
    await flushLogWrites()
  } else {
    mkdirSync(logsDir, { recursive: true })
    writeFileSync(join(logsDir, 'emdash.log'), '{"msg":"legacy"}\n')
    writeFileSync(join(logsDir, 'emdash.log.1'), '{"msg":"legacy backup"}\n')
    root.info('early main')
    log.warn('early task')
    userData = profile
    main.initLogging({ dir: logsDir, stdout: false, maxBytes: 1024 })
    await flushLogWrites()

    main.switchLogFileForOwner('owner-a')
    const accountTask = setLogFileOwner('owner-a')
    if (!accountTask) throw new Error('Account task log not initialized')
    root.info('account main')
    log.warn('account task')
    renameSync(accountTask, `${accountTask}.external`)
    writeFileSync(accountTask, '{"msg":"other process rotated here"}\n')
    log.warn('task after external rotation')
    main.switchLogFileForOwner(null)
    setLogFileOwner(null)
    root.info('anonymous main')
    log.warn('anonymous task')
    log.warn('Bearer\nfictionalpayload12345')

    main.switchLogFileForOwner('rotation')
    const rotationTask = setLogFileOwner('rotation')
    if (!rotationTask) throw new Error('Rotation task log not initialized')
    for (let index = 0; index < 7; index += 1) {
      root.info({ index }, '湛'.repeat(190))
      truncateSync(rotationTask, 5 * 1024 * 1024 - 8)
      log.warn('the crossing line', { index })
    }
  }
} else {
  process.env.GUGU_SESSION_LOG_FILE = taskFile
  const { log } = await import('../../../../../../apps/desktop/electron/session/main/lib/logger')
  main.initLogging({ dir: logsDir, stdout: false })
  const root = main.createLogger('fixture')
  if (mode === 'authorization') {
    const messages = [
      'authorization: Basic ZmljdGlvbmFsOnNhbXBsZQ==',
      'Authorization: Bearer short-test',
      'Authorization: Digest username="fixture-user", realm="fixture realm", response="fixture-proof"',
      'authorization: fictional-bare-value',
    ]
    for (const message of messages) {
      root.info(message)
      log.warn(message)
    }
    process.exit(0)
  }
  if (mode === 'redaction') {
    const fields = {
      password: 128731, pin: 3625, otp: 436982, secret: false,
      inputTokens: 5000, output_tokens: 27, retry_count: 3, tokenCount: 7,
      passwordTokens: 5, passwd_count: 6, passphraseCount: 7, secret_count: 8,
      'private keyCount': 9, devicePINCount: 10, otp_count: 11, pintokens: 12,
      accessTokens: ['fictional-access-token'], authTokens: 'fictional-auth-token',
      signatureValid: true, mapping: 18,
    }
    root.info(fields, 'credential fields')
    log.warn('credential fields', fields)
    process.exit(0)
  }
  if (mode === 'handled-crash') process.on('uncaughtException', () => process.exit(1))
  if (mode === 'handled-term') process.on('SIGTERM', () => process.exit(143))
  for (let index = 0; index < 32; index += 1) {
    root.info({ index }, 'exit probe')
    log.warn('exit probe', { index })
  }
  if (mode === 'handled-crash' || mode === 'uncaught') {
    // The fixture itself is an ESM evaluation, where a synchronous throw is
    // mediated by the module loader. Throw from the event loop instead.
    setImmediate(() => { throw new Error('test crash') })
  } else if (mode === 'handled-term' || mode === 'term') {
    process.kill(process.pid, 'SIGTERM')
  } else if (mode === 'kill') {
    process.kill(process.pid, 'SIGKILL')
  } else {
    process.exit(0)
  }
}
