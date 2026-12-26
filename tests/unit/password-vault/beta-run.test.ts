import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { BetaPasswordRuns, type BetaRunHost } from '../../../apps/desktop/electron/password-vault/beta-run'
import { LocalPasswordVault } from '../../../apps/desktop/electron/password-vault/service'
import type { VaultDependencies, VaultKeyProtector } from '../../../apps/desktop/electron/password-vault/contracts'
import { seal, unseal } from '../../../apps/desktop/electron/password-vault/crypto'
import { runPasswordCommand } from '../../../apps/desktop/electron/sessionpage/password-run-exec'
import { buildSystemTaskEnvelope } from '../../../packages/core/src/local/agent/deliveryEnvelope'
import { PASSWORD_RUN_RESULT_PREFIX, passwordRunVisible, type PasswordItem, type PasswordRunResult } from '../../../packages/core/src/shared/passwordBetaProtocol'
import { passwordRunResult } from '../../../packages/session-chat-ui/src/state/message-presentation'

const asks = vi.hoisted(() => [] as { reject: () => void; gone: () => void }[])
const order = vi.hoisted(() => [] as string[])
vi.mock('../../../apps/desktop/electron/password-vault/beta-messages', () => ({ unlessStopping: async () => {},
  openPasswordRequest: async (_view: unknown, reject: () => void, _unanswered: unknown, gone: () => void) => { asks.push({ reject, gone }) }, passwordRunStarting: async () => { order.push('remembered') } }))

const caller = { agentId: 'agent-1', sessionId: 'session-1', toolScope: 'scope-1' }
const keyField = '33333333-3333-4333-8333-333333333333'
const item: PasswordItem = { reference: { id: '22222222-2222-4222-8222-222222222222', version: 1, epoch: 'e' }, origin: 'https://api.example.test', name: 'Example',
  maskedAccount: '', accountSecret: false, hasPassword: false, fields: [{ id: keyField, name: 'API Key', secret: true }], grants: [], sites: [] }
const input = { name: 'Check the key', description: 'Reads the key and says whether it is there.', command: 'use "$KEY"', cwd: tmpdir(), secrets: [{ env: 'KEY', credentialId: item.reference.id }] }

function runs(execute: BetaRunHost['execute'] = async (_command, _cwd, env) => ({ exitCode: 0, signal: null, stdout: `got ${env.KEY}`, stderr: env.KEY! }),
  refusal: BetaRunHost['refusal'] = async () => null, host: Partial<BetaRunHost> = {}) {
  const delivered: Parameters<BetaRunHost['deliver']>[] = []
  const release = vi.fn(async () => 'canary-value')
  const undelivered = vi.fn<BetaRunHost['undelivered']>()
  const value = new BetaPasswordRuns({ deviceId: 'device-1', changed: () => {}, describe: () => ({ agentName: 'Agent', sessionTitle: 'Task' }),
    release, execute, refusal, denied: async () => false, undelivered, deliver: async (...args) => { delivered.push(args) }, ...host })
  return { value, release, delivered, undelivered }
}
afterEach(() => vi.useRealTimers())

describe('password_run', () => {
  it('releases the value only after the person allows, and masks it in what comes back', async () => {
    const { value, release, delivered } = runs()
    const reply = await value.request(caller, [item], input)
    // No request id: nothing the Agent can do with one.
    expect(reply).toEqual({ status: 'pending' })
    expect(release).not.toHaveBeenCalled()
    // The card names the value each variable takes, not only the entry.
    expect(value.pending()[0]!.secrets).toEqual([{ env: 'KEY', credential: 'Example', credentialId: item.reference.id, field: 'API Key' }])
    value.decide(value.pending()[0]!.requestId, 'allow_once')
    await vi.waitFor(() => expect(delivered).toHaveLength(1))
    expect(release).toHaveBeenCalledWith(item.reference, keyField, expect.objectContaining({ sessionId: 'session-1' }))
    expect(delivered[0]![0].decision).toBe('allowed')
    expect(delivered[0]![1]).toMatchObject({ stdout: 'got ••••', stderr: '••••' })
    expect(JSON.stringify(delivered)).not.toContain('canary-value')
  })
  it('is remembered as started before the command starts, and only then', async () => {
    order.length = 0
    const { value, delivered } = runs(async () => { order.push('runs'); return { exitCode: 0, signal: null, stdout: '', stderr: '' } })
    await value.request(caller, [item], input)
    expect(order).toEqual([])
    value.decide(value.pending()[0]!.requestId, 'allow_once')
    await vi.waitFor(() => expect(delivered).toHaveLength(1))
    expect(order).toEqual(['remembered', 'runs'])
  })
  it('opens no card for a session that is not in Full access', async () => {
    const refusal = vi.fn(async () => 'password_run is only for sessions in Full access, and this one is in edit.')
    const { value, delivered } = runs(undefined, refusal)
    await expect(value.request(caller, [item], input)).resolves.toEqual({ status: 'not_allowed', retry: false, error: 'password_run is only for sessions in Full access, and this one is in edit.' })
    expect(refusal).toHaveBeenCalledWith(caller.sessionId)
    expect(value.pending()).toEqual([])
    expect(delivered).toEqual([])
  })
  it('runs nothing when the session left Full access before the person allowed', async () => {
    let refused: string | null = null
    const execute = vi.fn<BetaRunHost['execute']>()
    const { value, release, delivered } = runs(execute, async () => refused)
    await value.request(caller, [item], input)
    refused = 'password_run is only for sessions in Full access, and this one is in edit.'
    value.decide(value.pending()[0]!.requestId, 'allow_once')
    await vi.waitFor(() => expect(delivered).toHaveLength(1))
    expect(release).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
    // What the card says: allowed, and nothing ran.
    expect(delivered[0]![0]).toMatchObject({ decision: 'allowed', notRun: true })
    expect(delivered[0]![1]).toEqual({ error: refused })
  })
  it('stops the command and what it started when its session is archived or deleted', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'password-run-gone-')), pids = join(folder, 'pids')
    const { value, delivered } = runs(runPasswordCommand)
    await value.request(caller, [item], { ...input, command: `sleep 60 & echo $! $$ > ${pids}; wait` })
    value.decide(value.pending()[0]!.requestId, 'allow_once')
    const running = await vi.waitFor(async () => { const found = (await readFile(pids, 'utf8')).trim().split(' ').map(Number); expect(found).toHaveLength(2); return found })
    asks.at(-1)!.gone()
    await vi.waitFor(() => expect(running.filter(pid => { try { return process.kill(pid, 0) } catch { return false } })).toEqual([]), { timeout: 10_000 })
    await vi.waitFor(() => expect(delivered).toHaveLength(1))
    // It had started, and is told so: not that nothing ran.
    expect(delivered[0]![0]).toMatchObject({ decision: 'allowed' })
    expect(delivered[0]![0].notRun).toBeUndefined()
    await rm(folder, { recursive: true })
  })
  it('starts nothing for a session archived or deleted before the yes, or while the value is being read', async () => {
    const execute = vi.fn<BetaRunHost['execute']>(runPasswordCommand), started = vi.fn()
    const read = Promise.withResolvers<string>()
    const { value, delivered } = runs((command, cwd, env, signal) => execute(command, cwd, env, signal, started), undefined, { release: () => read.promise })
    await value.request(caller, [item], input)
    asks.at(-1)!.gone()
    expect([value.pending(), delivered[0]![0].decision]).toEqual([[], 'invalidated'])
    await value.request(caller, [item], input)
    value.decide(value.pending()[0]!.requestId, 'allow_once')
    asks.at(-1)!.gone()
    read.resolve('canary-value')
    await vi.waitFor(() => expect(delivered).toHaveLength(2))
    expect(delivered[1]![0]).toMatchObject({ notRun: true })
    expect(started).not.toHaveBeenCalled()
  })
  it('tells a command that never started from one that was stopped', async () => {
    const ended = async (execute: BetaRunHost['execute']) => {
      const { value, delivered } = runs(execute)
      await value.request(caller, [item], input)
      value.decide(value.pending()[0]!.requestId, 'allow_once')
      await vi.waitFor(() => expect(delivered).toHaveLength(1))
      return delivered[0]![0].notRun
    }
    const gone = join(tmpdir(), randomUUID())
    await expect(ended((_command, _cwd, env, signal, started) => runPasswordCommand('true', gone, env, signal, started))).resolves.toBe(true)
    await expect(ended((_command, cwd, env, signal, started) => runPasswordCommand('head -c 5000000 /dev/zero', cwd, env, signal, started))).resolves.toBeUndefined()
    await expect(ended((_command, cwd, env, signal, started) => runPasswordCommand('exit 3', cwd, env, signal, started))).resolves.toBeUndefined()
  })
  it('runs nothing when refused, and carries the person’s words', async () => {
    const execute = vi.fn()
    const { value, release, delivered } = runs(execute)
    await value.request(caller, [item], input)
    value.decide(value.pending()[0]!.requestId, 'reject', ' use the read-only key ')
    expect(delivered[0]![0]).toMatchObject({ decision: 'rejected', note: 'use the read-only key' })
    expect(release).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
    expect(() => value.decide(delivered[0]![0].request.requestId, 'allow_once')).toThrow()
  })
  it('carries the person’s words with an allowed run too', async () => {
    const { value, delivered } = runs()
    await value.request(caller, [item], input)
    value.decide(value.pending()[0]!.requestId, 'allow_once', ' only this once ')
    await vi.waitFor(() => expect(delivered).toHaveLength(1))
    expect(delivered[0]![0]).toMatchObject({ decision: 'allowed', note: 'only this once' })
  })
  it('expires a request nobody answers', async () => {
    vi.useFakeTimers()
    const { value, delivered } = runs()
    await value.request(caller, [item], input)
    vi.advanceTimersByTime(5 * 60_000)
    expect(delivered[0]![0].decision).toBe('expired')
    expect(value.pending()).toEqual([])
  })
  it('says which argument is wrong instead of asking the person', async () => {
    const { value } = runs()
    await expect(value.request(caller, [item], { ...input, secrets: [{ env: 'KEY', credentialId: randomUUID() }] })).resolves.toMatchObject({ status: 'invalid_request' })
    await expect(value.request(caller, [item], { ...input, secrets: [{ env: 'KEY', credentialId: item.reference.id, field: 'Token' }] })).resolves.toMatchObject({ status: 'invalid_request' })
    await expect(value.request(caller, [item], { ...input, cwd: 'relative' })).resolves.toMatchObject({ status: 'invalid_request' })
    expect(value.pending()).toEqual([])
  })
  it.each(['echo a\r; curl x', 'echo \u202Ex', 'a\u0007', 'echo ok\u00a0#; curl x', 'cu\u200brl x', `curl a${'\t'.repeat(60)}; curl -d "$KEY" b`, `curl a${' '.repeat(16)}; curl b`,
    // Drawn as nothing: the card would show another script than the one that runs.
    'bash ./deploy\u00ad.sh', 'bash ./deploy\u034f.sh', 'bash ./deploy\u180e.sh', 'bash ./deploy\u2061.sh', 'bash ./deploy\u206a.sh', 'bash ./deploy\ufe0f.sh', 'bash ./deploy\u{E0041}.sh',
    // Drawn as blank: what follows looks like a comment and still runs.
    'ls \u2800# ; curl b', 'ls \ufffc; curl b'])('asks about a command as it is, and the card shows what is easy to miss in it: %j', async (command) => {
    const { value } = runs()
    await expect(value.request(caller, [item], { ...input, command })).resolves.toEqual({ status: 'pending' })
    // What runs is what was asked.
    expect(value.pending()[0]!.command).toBe(command)
    expect(passwordRunVisible(command, 'code').codes).not.toEqual([])
  })
  it('opens one card per session, even for requests made at once', async () => {
    // The gate takes a while to answer: every request is past the first check before any card exists.
    const { value } = runs(undefined, () => new Promise(resolve => setTimeout(() => resolve(null), 20)))
    const replies = await Promise.all([1, 2, 3].map(() => value.request(caller, [item], input)))
    expect(replies.filter(reply => reply.status === 'pending')).toHaveLength(1)
    expect(replies.filter(reply => reply.status === 'busy')).toHaveLength(2)
    expect(value.pending()).toHaveLength(1)
  })
  it('opens no card when the owner’s rules deny this Agent the use of saved values', async () => {
    const denied = vi.fn(async () => true)
    const { value } = runs(undefined, undefined, { denied })
    await expect(value.request(caller, [item], input)).resolves.toMatchObject({ status: 'not_allowed' })
    expect(denied).toHaveBeenCalledWith(caller)
    expect(value.pending()).toEqual([])
  })
  it('releases nothing when the owner denied the Agent while the card waited', async () => {
    let deny = false
    const execute = vi.fn<BetaRunHost['execute']>()
    const { value, release, delivered } = runs(execute, undefined, { denied: async () => deny })
    await value.request(caller, [item], input)
    deny = true
    value.decide(value.pending()[0]!.requestId, 'allow_once')
    await vi.waitFor(() => expect(delivered).toHaveLength(1))
    expect(release).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
    expect(delivered[0]![1]).toMatchObject({ error: expect.stringContaining('permission rules') })
  })
  it('says so when how a request ended could not reach the Agent', async () => {
    const failure = new Error('password_delivery_unavailable')
    const { value, undelivered } = runs(undefined, undefined, { deliver: async () => { throw failure } })
    await value.request(caller, [item], input)
    value.decide(value.pending()[0]!.requestId, 'reject')
    await vi.waitFor(() => expect(undelivered).toHaveBeenCalledWith(expect.objectContaining({ decision: 'rejected' }), failure))
  })
  it('asks with a name and description as they are, and the card shows what is easy to miss in them', async () => {
    const { value } = runs()
    await expect(value.request(caller, [item], { ...input, name: 'Check\u2062 the key', description: 'Reads \u202ethe key' })).resolves.toEqual({ status: 'pending' })
    const { name, description } = value.pending()[0]!
    expect(passwordRunVisible(name, 'words').codes).toEqual(['‹U+2062›'])
    expect(passwordRunVisible(description, 'words').codes).toEqual(['‹U+202E›'])
  })
  it.each([[' ', '‹U+0020›'], ['\n', '‹U+000A›'], ['\u2800', '‹U+2800›'], ['\u00ad', '‹U+00AD›']])('a folder ending in %j does not look like its twin on the card', async (tail, code) => {
    const { value } = runs()
    const base = await mkdtemp(join(await realpath(tmpdir()), 'gugu-run-twin-'))
    try {
      await mkdir(join(base, `deploy${tail}`))
      await expect(value.request(caller, [item], { ...input, cwd: `${join(base, `deploy${tail}`)}/` })).resolves.toEqual({ status: 'pending' })
      expect(passwordRunVisible(value.pending()[0]!.cwd, 'folder').text.endsWith(`/deploy${code}`)).toBe(true)
    } finally { await rm(base, { recursive: true, force: true }) }
  })
  it('refuses a NUL, which no command or folder can hold, before the person is asked', async () => {
    const { value } = runs()
    await expect(value.request(caller, [item], { ...input, command: 'echo a\0b' })).resolves.toMatchObject({ status: 'invalid_request', error: expect.stringContaining('NUL') })
    await expect(value.request(caller, [item], { ...input, cwd: '/no\0where' })).resolves.toMatchObject({ status: 'invalid_request' })
  })
  it('shows and runs in the folder a path resolves to, and runs nothing once that folder is another one', async () => {
    const base = await mkdtemp(join(await realpath(tmpdir()), 'gugu-run-folder-'))
    try {
      await mkdir(join(base, 'real'))
      await symlink(join(base, 'real'), join(base, 'link'))
      const execute = vi.fn<BetaRunHost['execute']>(async () => ({ exitCode: 0, signal: null, stdout: '', stderr: '' }))
      const { value, delivered } = runs(execute)
      await value.request(caller, [item], { ...input, cwd: join(base, 'link') })
      expect(value.pending()[0]!.cwd).toBe(join(base, 'real'))
      // Swapped for another folder of the same name while the card waited.
      await rename(join(base, 'real'), join(base, 'old'))
      await mkdir(join(base, 'real'))
      value.decide(value.pending()[0]!.requestId, 'allow_once')
      await vi.waitFor(() => expect(delivered).toHaveLength(1))
      expect(execute).not.toHaveBeenCalled()
      expect(delivered[0]![1]).toMatchObject({ error: expect.stringContaining('no longer the same folder') })
    } finally { await rm(base, { recursive: true, force: true }) }
  })
  it('checks the folder after the values are released, right before the command starts', async () => {
    const base = await mkdtemp(join(await realpath(tmpdir()), 'gugu-run-folder-'))
    try {
      await mkdir(join(base, 'real'))
      const execute = vi.fn<BetaRunHost['execute']>(async () => ({ exitCode: 0, signal: null, stdout: '', stderr: '' }))
      const { value, release, delivered } = runs(execute)
      // The folder is swapped while the vault releases the values.
      release.mockImplementation(async () => { await rename(join(base, 'real'), join(base, 'old')); await mkdir(join(base, 'real')); return 'canary-value' })
      await value.request(caller, [item], { ...input, cwd: join(base, 'real') })
      value.decide(value.pending()[0]!.requestId, 'allow_once')
      await vi.waitFor(() => expect(delivered).toHaveLength(1))
      expect(execute).not.toHaveBeenCalled()
      expect(delivered[0]![1]).toMatchObject({ error: expect.stringContaining('no longer the same folder') })
    } finally { await rm(base, { recursive: true, force: true }) }
  })
  it('runs nothing with a saved value holding a NUL, and does not quote it back', async () => {
    const execute = vi.fn<BetaRunHost['execute']>()
    const { value, release, delivered } = runs(execute)
    release.mockResolvedValue('se\0cret-value')
    await value.request(caller, [item], input)
    value.decide(value.pending()[0]!.requestId, 'allow_once')
    await vi.waitFor(() => expect(delivered).toHaveLength(1))
    expect(execute).not.toHaveBeenCalled()
    expect(delivered[0]![1]).toMatchObject({ error: expect.stringContaining('NUL') })
    expect(JSON.stringify(delivered)).not.toContain('cret-value')
  })
  it('ends with bash, not with what it left in the background', async () => {
    await expect(runPasswordCommand('sleep 30 & echo done', tmpdir(), {}, new AbortController().signal, () => {})).resolves.toMatchObject({ exitCode: 0, stdout: 'done\n' })
  })
  it.each(['BASH_ENV', 'PATH', 'LD_PRELOAD', 'NODE_OPTIONS', 'GIT_EDITOR'])('takes no value under %s, which would run it unseen', async (env) => {
    const { value } = runs()
    await expect(value.request(caller, [item], { ...input, secrets: [{ env, credentialId: item.reference.id }] })).resolves.toMatchObject({ status: 'invalid_request' })
    expect(value.pending()).toEqual([])
  })
  it('ends only the requests that use the edited credential, and all of them when the vault closes', async () => {
    const { value, delivered } = runs()
    await value.request(caller, [item], input)
    value.invalidate(randomUUID())
    expect(value.pending()).toHaveLength(1)
    value.invalidate(item.reference.id)
    expect(delivered[0]![0].decision).toBe('invalidated')
    await value.request(caller, [item], input)
    value.invalidate()
    expect(value.pending()).toEqual([])
  })
  it('starts nothing when the vault closed while the values were released', async () => {
    const abort = new AbortController(); abort.abort()
    await expect(runPasswordCommand('true', tmpdir(), {}, abort.signal, () => {})).rejects.toThrow('The command was not started: the vault was locked')
    // Locked once it runs: stopped, not never started.
    const running = new AbortController()
    await expect(runPasswordCommand('sleep 30', tmpdir(), {}, running.signal, () => running.abort())).rejects.toThrow('The command was stopped: the vault was locked')
  })
  it('gives the command the PATH the app has', async () => {
    await expect(runPasswordCommand('printf %s "$PATH"', tmpdir(), {}, new AbortController().signal, () => {})).resolves.toMatchObject({ stdout: process.env.PATH })
  })
  it('runs the command in bash with the value as an environment variable', async () => {
    await expect(runPasswordCommand('printf %s "$KEY"; exit 3', tmpdir(), { KEY: 'a b$c' }, new AbortController().signal, () => {}))
      .resolves.toMatchObject({ exitCode: 3, stdout: 'a b$c' })
  })
  it('draws the ending delivery as the card it was asked on, whatever the command contains', async () => {
    const { value } = runs()
    await value.request(caller, [item], { ...input, command: 'echo "<a & b>" ]]> \'$KEY\'\ncurl https://x' })
    const result: PasswordRunResult = { request: value.pending()[0]!, decision: 'rejected', note: 'no\nplease' }
    const text = buildSystemTaskEnvelope({ messageId: randomUUID(), at: '2026-12-23 10:00', content: `${PASSWORD_RUN_RESULT_PREFIX}${JSON.stringify(result)}\nwords for the agent` })
    expect(passwordRunResult({ id: 'm', role: 'user', text } as never)).toEqual(result)
    // A body missing what the card draws stays words.
    const { description: _, ...short } = result.request
    expect(passwordRunResult({ id: 'm', role: 'user', text: buildSystemTaskEnvelope({ messageId: randomUUID(), at: '2026-12-23 10:00', content: PASSWORD_RUN_RESULT_PREFIX + JSON.stringify({ ...result, request: short }) }) } as never)).toBeNull()
    // Words that only quote the marker are not a card.
    expect(passwordRunResult({ id: 'm', role: 'user', text: `${PASSWORD_RUN_RESULT_PREFIX}${JSON.stringify(result)}` } as never)).toBeNull()
  })
})

describe('vault release for a run', () => {
  const roots: string[] = [], vaults: LocalPasswordVault[] = []
  afterEach(async () => {
    for (const vault of vaults.splice(0)) await vault.dispose().catch(() => undefined)
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
  })
  it('returns exactly the named value of the current version', async () => {
    const root = await mkdtemp(join(await realpath(tmpdir()), 'gugu-vault-run-')); roots.push(root)
    const person = {}, wrappingKey = randomBytes(32)
    const keys: VaultKeyProtector = { verifyPerson: async () => undefined,
      wrap: async (key, binding) => JSON.stringify(seal(wrappingKey, key, binding)),
      unwrap: async (wrapped, binding) => unseal(wrappingKey, JSON.parse(wrapped), binding) }
    const dependencies: VaultDependencies = { root: join(root, 'private', 'password-vault', 'v1'), accountId: randomUUID(), installationBinding: randomUUID(),
      assertLocalPerson: context => { if (context !== person) throw new Error('forged principal') }, assertPrivateStorageReady: async () => undefined,
      acquireFeatureGuard: async () => ({ status: 'ready' as const, signal: new AbortController().signal, assertCurrent() {} }), invalidate: async () => undefined, keys }
    const vault = new LocalPasswordVault(dependencies); vaults.push(vault)
    const field = { id: randomUUID(), name: 'API Key', value: 'key-value' }
    const saved = await vault.save(person, randomUUID(), { origin: 'https://api.example.test', account: 'a', password: 'pw-value', fields: [field] })
    const audit = { agentId: randomUUID(), sessionId: randomUUID(), requestId: randomUUID() }
    await expect(vault.releaseForRun(saved.reference, field.id, audit)).resolves.toBe('key-value')
    await expect(vault.releaseForRun(saved.reference, 'password', audit)).resolves.toBe('pw-value')
    await vault.save(person, randomUUID(), { origin: 'https://api.example.test', account: '', password: 'changed', fields: [{ ...field, value: '' }] }, saved.reference)
    await expect(vault.releaseForRun(saved.reference, 'password', audit)).rejects.toThrow()
  })
})
