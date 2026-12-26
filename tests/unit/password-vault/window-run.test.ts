import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes, randomUUID } from 'node:crypto'
import type { GuguMcpContext } from '../../../apps/desktop/electron/acp-engine-utils'
import type { VaultKeyProtector } from '../../../apps/desktop/electron/password-vault/contracts'
import type { BetaRunHost, RunEnded, RunOutput } from '../../../apps/desktop/electron/password-vault/beta-run'
import type { PasswordRequestView, PasswordUiCommand, PasswordUiReply } from '../../../packages/core/src/shared/passwordBetaProtocol'
import { seal, unseal } from '../../../apps/desktop/electron/password-vault/crypto'
import { defaultPermissionPolicy } from '../../../apps/desktop/electron/permissions/rules'

const h = vi.hoisted(() => {
  vi.stubGlobal('__GUGU_TIER__', 'beta')
  return { root: '', keys: undefined as unknown as VaultKeyProtector, person: undefined as unknown as (...args: unknown[]) => Promise<PasswordUiReply>,
    asks: [] as { view: PasswordRequestView; reject: () => Promise<void>; unanswered: () => boolean; gone: () => Promise<void> }[],
    mayRun: undefined as unknown as (run: { requestId: string; sessionId: string; start: boolean }) => Promise<unknown>, logged: [] as unknown[], starting: [] as string[], unremembered: false, stopping: undefined as Promise<void> | undefined }
})
vi.mock('electron', () => ({ app: { getPath: () => h.root, once() {} }, ipcMain: { handle: (_channel: string, answer: typeof h.person) => { h.person = answer } } }))
vi.mock('../../../apps/desktop/electron/password-vault/system-keys', () => ({ systemVaultKeyProtector: () => h.keys }))
vi.mock('@gugu/core/local/state/agentFileBoundary', async original => ({ ...await original<typeof import('@gugu/core/local/state/agentFileBoundary')>(), protectedPrivateStorageStatus: async () => ({ status: 'ready' }) }))
vi.mock('../../../apps/desktop/electron/sessionpage/host-api/password-vault-log', () => ({ log: { warn() {} } }))
vi.mock('../../../apps/desktop/electron/lib/logger', () => { const log = (...entry: unknown[]) => { h.logged.push(entry) }; return { createLogger: () => ({ info: log, warn: log, error: log, debug: log }) } })
// The window of a computer whose accounts have their own processes: the Agents' sessions are not here.
vi.mock('../../../apps/desktop/electron/sessionpage/host-api/password-vault', () => ({
  browserWebContentsRegistry: { browsersOfSession: () => [], registeredPartitions: new Set() },
  passwordGrantSubjects: () => { throw new Error('no such session') }, passwordRequestPresentation: () => { throw new Error('no such session') },
  windowWorkspaceRequest: () => ({ passwordRun: h.mayRun }),
}))
vi.mock('../../../apps/desktop/electron/password-vault/beta-messages', () => ({ unlessStopping: async () => h.stopping,
  RUN_RESULT_LOST: '它可能已经跑了一部分',
  passwordRunStarting: async (_sessionId: string, requestId: string) => { if (h.unremembered) throw new Error('database is locked'); h.starting.push(requestId) },
  openPasswordRequest: async (view: PasswordRequestView, reject: () => Promise<void>, unanswered: () => boolean, gone: () => Promise<void>) => { h.asks.push({ view, reject, unanswered, gone }) } }))
import * as window from '../../../apps/desktop/electron/password-vault/beta-host'
import { mayRunPasswordCommand } from '../../../apps/desktop/electron/password-vault/account-runs'
import { createServerPasswordAgent } from '../../../apps/desktop/electron/password-vault/server-agent'
import { PASSWORD_AGENT_RPC, windowRunSchema } from '../../../apps/desktop/electron/password-vault/server-delivery'
import { runPasswordCommand } from '../../../apps/desktop/electron/sessionpage/password-run-exec'

const a = randomUUID(), b = randomUUID(), device = randomUUID(), agentId = randomUUID(), sessionId = randomUUID(), SECRET = 'canary-run-secret'
const context = { kind: 'social', expectedOwnerUserId: a, subjectId: agentId, nativeSessionId: sessionId } as unknown as GuguMcpContext
const page = { webContents: { mainFrame: {}, send() {} }, isDestroyed: () => false }
type Told = { result: RunEnded; output?: RunOutput | { error: string } }
let shown: string | null, linked: boolean, told: Told[], refused: string | null, sent: string[], runs: string[]
let slow: (payload: unknown) => Promise<void> | undefined, asking: () => Promise<void> | undefined
let broken: PromiseWithResolvers<never>, execute: BetaRunHost['execute']

/** The link: JSON both ways, and what waits on it fails when it closes. */
const callWindow = async (payload: unknown) => {
  if (!linked) throw new Error('No window of this computer is connected')
  await slow(payload)
  sent.push(JSON.stringify(payload))
  const answer = await Promise.race([window.answerPasswordWindowCall(JSON.parse(JSON.stringify(payload)), a), broken.promise])
  sent.push(JSON.stringify(answer))
  return JSON.parse(JSON.stringify(answer)) as { result?: unknown }
}
function breakLink() { linked = false; broken.promise.catch(() => {}); broken.reject(new Error('The window closed its link')); window.passwordAccountProcessLost(a) }
const agent = () => createServerPasswordAgent({
  ownerId: async () => a, thisDevice: async () => device, desktops: async () => [device], call: (_device, payload) => callWindow(payload),
  describe: () => ({ agentName: '研究助理', sessionTitle: '查用量' }), deliver: async () => {}, deliverSave: async () => {}, home: () => h.root, privateLogin: null,
  runs: { refusal: async () => { await asking(); return refused }, deliver: async (result, output) => { told.push({ result, ...(output ? { output } : {}) }) } },
})
const person = (command: PasswordUiCommand) => h.person({ sender: page.webContents, senderFrame: page.webContents.mainFrame }, shown, command)
const cards = async () => { const reply = await person({ type: 'snapshot' }); return reply.ok ? reply.snapshot.runs ?? [] : [] }
const allow = (requestId: string) => person({ type: 'decide', requestId, decision: 'allow_once' })
const heard = async (count = 1) => { await vi.waitFor(() => expect(told).toHaveLength(count)); return told.at(-1)! }
let credentialId = ''
const ask = (process: ReturnType<typeof agent>, command = 'curl "$KEY"') =>
  process.run(context, { name: '查用量', description: '用密钥查这个月的用量。', command, cwd: h.root, secrets: [{ env: 'KEY', credentialId }] }) as Promise<{ status: string; error?: string }>
/** Asked and on the card; its request id is the window's and the account process's alike. */
async function onCard(process = agent(), command?: string) {
  expect(await ask(process, command)).toEqual({ status: 'pending' })
  const [card] = await cards()
  expect(h.asks.at(-1)!.view.requestId).toBe(card!.requestId)
  return { process, requestId: card!.requestId }
}

beforeEach(async () => {
  slow = asking = () => undefined
  shown = a; linked = true; told = []; refused = null; sent = []; runs = []; broken = Promise.withResolvers<never>()
  h.asks.length = h.logged.length = h.starting.length = 0; h.unremembered = false; h.stopping = undefined
  h.mayRun = run => mayRunPasswordCommand(run)
  execute = async (command, _cwd, env, _signal, started) => { started(); runs.push(command); return { exitCode: 0, signal: null, stdout: `got ${env.KEY}`, stderr: env.KEY! } }
  h.root = await mkdtemp(join(await realpath(tmpdir()), 'password-window-run-'))
  vi.stubEnv('GUGU_HOME', h.root)
  const key = randomBytes(32)
  h.keys = { verifyPerson: async () => {}, wrap: async (bytes, binding) => JSON.stringify(seal(key, bytes, binding)),
    unwrap: async (wrapped, binding) => unseal(key, JSON.parse(wrapped), binding) }
  window.installPasswordBetaHost({ window: () => page as never, account: async () => shown, device: () => device, deliver: async () => {}, deliverSave: async () => {},
    runCommand: (...args) => execute(...args), runRefusal: async () => { throw new Error('no such session') }, deliverRun: async () => { throw new Error('no such session') },
    readPolicy: async () => defaultPermissionPolicy(), verifyOwner: async () => {}, presence: () => 'active', notify() {},
    changes: async () => async () => {}, atMachine: () => () => {}, rpc: async () => ({ initialized: false }) })
  await window.passwordVaultOwnerChanged(a)
  const saved = await person({ type: 'save', origin: 'https://api.example.test', name: '用量接口', account: '', password: SECRET, fields: [] })
  if (!saved.ok) throw new Error('not saved')
  credentialId = saved.snapshot.items[0]!.reference.id
})
afterEach(async () => {
  await window.passwordVaultOwnerChanged(null)
  vi.useRealTimers(); vi.unstubAllEnvs()
  await rm(h.root, { force: true, recursive: true })
})

describe('password_run of an Agent whose account has its own process: the window runs the command', () => {
  it('asks where the Agent\'s session is, runs on the person\'s yes, and tells the Agent there', async () => {
    const { requestId } = await onCard()
    expect(h.asks).toMatchObject([{ view: { kind: 'run', requestId, agentName: '研究助理', sessionTitle: '查用量', command: 'curl "$KEY"', secrets: [{ env: 'KEY', credential: '用量接口', field: 'password' }] } }])
    expect(told).toEqual([])
    expect(await allow(requestId)).toMatchObject({ ok: true })
    expect(await heard()).toMatchObject({ result: { decision: 'allowed', request: { requestId, sessionId } }, output: { exitCode: 0, stdout: 'got ••••', stderr: '••••' } })
    expect(await cards()).toEqual([])
    expect(h.starting).toEqual([requestId])
  })

  it('runs nothing that could not first be remembered as started', async () => {
    const { requestId } = await onCard()
    h.unremembered = true
    await allow(requestId)
    expect(await heard()).toMatchObject({ output: { error: expect.any(String) as string } })
    expect(runs).toEqual([])
  })

  it('keeps the value out of the link, the logs, the errors and the disk of the account', async () => {
    const { process, requestId } = await onCard()
    await allow(requestId); await heard()
    execute = async (_command, _cwd, env) => { throw new Error(`cannot use ${env.KEY}`) }
    const second = await onCard(process)
    await allow(second.requestId)
    expect((await heard(2)).output).toEqual({ error: 'cannot use ••••' })
    const files = await Promise.all((await readdir(h.root, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile()).map(entry => readFile(join(entry.parentPath, entry.name), 'latin1')))
    expect(files.length).toBeGreaterThan(0)
    for (const text of [...sent, JSON.stringify(h.logged), JSON.stringify(told), JSON.stringify(h.asks), ...files]) expect(text).not.toContain(SECRET)
  })

  it('asks the session both times, and runs nothing when it no longer may', async () => {
    refused = 'password_run is only for sessions in Full access, and this one is in edit.'
    const process = agent()
    expect(await ask(process)).toEqual({ status: 'not_allowed', retry: false, error: refused })
    expect(await cards()).toEqual([])
    refused = null
    const { requestId } = await onCard(process)
    refused = 'This session no longer exists.'
    await allow(requestId)
    expect(await heard()).toMatchObject({ result: { decision: 'allowed', notRun: true }, output: { error: refused } })
    expect([runs, h.starting]).toEqual([[], []])
  })

  it('takes one yes once, however often it is given while the session is asked', async () => {
    const { requestId } = await onCard(), answer = Promise.withResolvers<void>(), asked: boolean[] = []
    let again: string | null = null
    h.mayRun = async run => { asked.push(run.start); await answer.promise; return mayRunPasswordCommand(run) }
    await allow(requestId)
    expect(await allow(requestId)).toMatchObject({ ok: false })
    expect(h.asks[0]!.unanswered()).toBe(true)
    // Nor while the command runs, by the yes that started it.
    execute = async (command, _cwd, _env, _signal, started) => { started(); runs.push(command); again = await mayRunPasswordCommand({ requestId, sessionId, start: true }); return { exitCode: 0, signal: null, stdout: '', stderr: '' } }
    answer.resolve()
    await heard()
    expect(again).toMatch(/no longer waiting/)
    expect(await allow(requestId)).toMatchObject({ ok: false })
    expect([runs, asked]).toEqual([['curl "$KEY"'], [true]])
    expect(await mayRunPasswordCommand({ requestId, sessionId, start: true })).toMatch(/no longer waiting/)
  })

  it('runs only the request the session has open', async () => {
    const { requestId } = await onCard()
    expect(await mayRunPasswordCommand({ requestId: randomUUID(), sessionId, start: true })).toMatch(/no longer waiting/)
    expect(await mayRunPasswordCommand({ requestId, sessionId: randomUUID(), start: true })).toMatch(/no longer waiting/)
    // The account's process started again: it knows nothing of the request.
    agent()
    await allow(requestId)
    expect(await heard()).toMatchObject({ result: { decision: 'allowed', notRun: true } })
    expect(runs).toEqual([])
  })

  it.each([['does not answer', () => new Promise(() => {})], ['answers something else', async () => undefined], ['fails', async () => { throw new Error(SECRET) }]])(
    'runs nothing when the session %s', async (_name, answer) => {
      const { requestId } = await onCard()
      h.mayRun = answer
      vi.useFakeTimers({ shouldAdvanceTime: true })
      await allow(requestId)
      await vi.advanceTimersByTimeAsync(10_100)
      expect(await heard()).toMatchObject({ result: { decision: 'allowed', notRun: true }, output: { error: 'The session could not be asked whether it may run this command.' } })
      expect(runs).toEqual([])
    })

  it('ends with a no on the card, a no where the session is, or nobody answering', async () => {
    const { process, requestId } = await onCard()
    await person({ type: 'decide', requestId, decision: 'reject', note: '换一个密钥' })
    expect(await heard()).toMatchObject({ result: { decision: 'rejected', note: '换一个密钥' } })
    await onCard(process)
    await h.asks.at(-1)!.reject()
    expect(await heard(2)).toMatchObject({ result: { decision: 'rejected' } })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    // Stopping the session's turn leaves the request as it is, as in one process: it ends here at the latest.
    await onCard(process)
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 100)
    expect(await heard(3)).toMatchObject({ result: { decision: 'expired' } })
    expect([runs, await cards()]).toEqual([[], []])
  })

  // What the window is told may still be on its way when the person says yes there.
  it.each([
    ['a no where the session is', () => h.asks.at(-1)!.reject(), 'rejected'],
    ['the session archived', () => h.asks.at(-1)!.gone(), 'invalidated'],
  ] as const)('starts nothing after %s, even when the yes on the card comes before the window hears of it', async (_name, endHere, decision) => {
    const { requestId } = await onCard(), late = Promise.withResolvers<void>()
    slow = payload => (payload as { op?: string }).op === 'runEnd' ? late.promise : undefined
    const ending = endHere()
    expect(await allow(requestId)).toMatchObject({ ok: true })
    const { result } = await heard()
    late.resolve()
    await ending
    expect(result).toMatchObject({ decision })
    expect([runs, told]).toEqual([[], [{ result }]])
  })

  it('starts nothing when the session is archived while it is being asked', async () => {
    const { requestId } = await onCard(), looked = Promise.withResolvers<void>()
    asking = () => looked.promise
    await allow(requestId)
    expect(h.asks[0]!.unanswered()).toBe(false)
    void h.asks[0]!.gone()
    looked.resolve()
    expect(await heard()).toMatchObject({ result: { decision: 'invalidated' } })
    expect(runs).toEqual([])
  })

  it('does not call a running command ended by a no that came too late, nor when the link then breaks', async () => {
    execute = async (command, _cwd, _env, signal, started) => {
      started(); runs.push(command)
      await new Promise(resolve => signal.addEventListener('abort', resolve))
      return { exitCode: 0, signal: null, stdout: '', stderr: '' }
    }
    const { requestId } = await onCard()
    await allow(requestId)
    await vi.waitFor(() => expect(runs).toHaveLength(1))
    await h.asks[0]!.reject()
    breakLink()
    const { result, output } = await heard()
    expect(result).toMatchObject({ decision: 'allowed' })
    expect((output as { error: string }).error).toMatch(/可能已经跑了一部分/)
  })

  it('takes the card away when the session is archived or deleted', async () => {
    await onCard()
    await h.asks[0]!.gone()
    expect(await heard()).toMatchObject({ result: { decision: 'invalidated' } })
    expect(await cards()).toEqual([])
  })

  it('ends what waits when the link breaks, and a yes after that runs nothing', async () => {
    const { requestId } = await onCard()
    breakLink()
    expect(await heard()).toMatchObject({ result: { decision: 'invalidated' } })
    expect(await allow(requestId)).toMatchObject({ ok: false })
    expect(runs).toEqual([])
  })

  it.each([['the link breaks', async () => breakLink(), 'allowed'], ['another account is shown', async () => { shown = b; await window.passwordVaultOwnerChanged(b) }, 'allowed'],
    // Restored within the moment that takes, the session hears it: part of the command may have run.
    ['its session is archived or deleted', () => h.asks[0]!.gone(), 'allowed']] as const)(
    'stops a running command with what it started when %s', async (_name, change, decision) => {
      const pids = join(h.root, 'pids')
      execute = runPasswordCommand
      const { requestId } = await onCard(agent(), `sleep 60 & echo $! $$ > ${pids}; wait`)
      await allow(requestId)
      const running = await vi.waitFor(async () => { const found = (await readFile(pids, 'utf8')).trim().split(' ').map(Number); expect(found).toHaveLength(2); return found })
      await change()
      const alive = () => running.filter(pid => { try { return process.kill(pid, 0) } catch { return false } })
      await vi.waitFor(() => expect(alive()).toEqual([]), { timeout: 10_000 })
      const { result, output } = await heard()
      expect(result).toMatchObject({ decision })
      expect(result.notRun).toBeUndefined()
      if (decision === 'allowed') expect((output as { error: string }).error).toMatch(/可能已经跑了一部分|was stopped/)
    })

  it.each([['the link breaks', async () => breakLink()], ['another account is shown', async () => { shown = b; await window.passwordVaultOwnerChanged(b) }]])(
    'leaves the telling to the next start when %s because the process is stopping', async (_name, change) => {
      const stays = Promise.withResolvers<void>()
      h.stopping = stays.promise
      await onCard()
      await change()
      await new Promise(resolve => setTimeout(resolve, 50))
      expect(told).toEqual([])
      stays.resolve()
      expect(await heard()).toMatchObject({ result: { decision: 'invalidated' } })
    })

  it('masks a value printed in two pieces and on stderr, and cuts what is too long for the Agent', async () => {
    execute = runPasswordCommand
    const { process, requestId } = await onCard(agent(), 'printf "%s" "${KEY:0:6}"; sleep 0.2; printf "%s" "${KEY:6}"; printf "%s" "$KEY" >&2')
    await allow(requestId)
    expect((await heard()).output).toMatchObject({ stdout: '••••', stderr: '••••' })
    // Control characters are six times as long in JSON: whole, this would not go through the link.
    const long = await onCard(process, 'head -c 3000000 /dev/zero; printf "%s" "$KEY"')
    await allow(long.requestId)
    const { stdout } = (await heard(2)).output as RunOutput
    expect(stdout.length).toBeLessThan(10_100)
    expect(stdout).toMatch(/中间省略 \d+ 个字符[\s\S]*••••$/)
    expect(Math.max(...sent.map(text => text.length))).toBeLessThan(200_000)
  })

  it('is asked over the window\'s own link only', async () => {
    const asked = { op: 'run', requestId: randomUUID(), caller: { deviceId: device, sessionId, agentId, agentName: 'x', sessionTitle: 'y' }, toolScope: 'x', name: 'n', description: 'd', command: 'true', cwd: h.root, secrets: [{ env: 'KEY', credentialId }] }
    expect(windowRunSchema.safeParse(asked).success).toBe(true)
    // Another machine of the account: by its device RPC, passed on by the account's process, or straight to the vault's.
    expect(await window.answerPasswordWindowCall({ rpc: PASSWORD_AGENT_RPC, user: a, payload: asked }, a)).toMatchObject({ error: { code: 'PASSWORD_UNAVAILABLE' } })
    expect(await window.passwordBetaRemoteHandlers()[PASSWORD_AGENT_RPC](asked, { request: { user_id: a } })).toMatchObject({ error: { code: 'PASSWORD_UNAVAILABLE' } })
    // An account the window does not show: its link refuses it (server/ssh-link-ipc.ts), and so does the vault behind that.
    expect(await window.answerPasswordWindowCall(asked, b)).toMatchObject({ error: { code: 'PASSWORD_UNAVAILABLE' } })
    expect(await cards()).toEqual([])
  })
})
