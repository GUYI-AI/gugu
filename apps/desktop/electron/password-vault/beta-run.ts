import { randomUUID } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { PasswordItem, PasswordRunRequest, PasswordRunResult } from '@gugu/core/shared/passwordBetaProtocol'
import type { CredentialReference } from './contracts'
import { openPasswordRequest, passwordRunStarting } from './beta-messages'

const PENDING_MS = 5 * 60_000
/** Names the shell or an interpreter takes code from: a saved value under one of them would run without the card showing it. */
const RUNS_CODE = /^(BASH.*|ENV|SHELLOPTS|PS4|PROMPT_COMMAND|IFS|PATH|HOME|ZDOTDIR|LD_.*|DYLD_.*|NODE_OPTIONS|NODE_PATH|PYTHON(HOME|PATH|STARTUP)|PERL5(LIB|OPT|DB)|RUBY(LIB|OPT)|EDITOR|VISUAL|PAGER|GIT_(SSH|SSH_COMMAND|ASKPASS|EXEC_PATH|EXTERNAL_DIFF|EDITOR|SEQUENCE_EDITOR|PAGER|CONFIG.*))$/

export interface RunInput { name: string; description: string; command: string; cwd: string; secrets: { env: string; credentialId: string; field?: string }[] }
export interface RunOutput { exitCode: number | null; signal: string | null; stdout: string; stderr: string }
/** How a request ended, with the request as this process holds it. */
export type RunEnded = PasswordRunResult & { request: PasswordRunRequest }
type Source = { env: string; reference: CredentialReference; key: string }
/** Who asks, as the owner's password permission rules name them. */
export type RunCaller = { agentId: string; sessionId: string; toolScope: string }
/** How a run ended, as the process that has the Agent's session is told. */
export type RunAnswer = Omit<PasswordRunResult, 'request'> & { output?: RunOutput | { error: string } }
/** An Agent whose session is in its account's own process (account-runs.ts): that process named the request, says whether
 * the session may run it, and tells the Agent how it ended. */
export interface RemoteRun { requestId: string; agentName: string; sessionTitle: string; refusal(start: boolean): Promise<string | null> }
type Run = { remote?: RemoteRun & { ended: PromiseWithResolvers<RunAnswer> }; view: PasswordRunRequest; caller: RunCaller; folder: string; sources: Source[]; status: 'pending' | 'running' | 'ended'; started?: true; note?: string; abort: AbortController; timer?: ReturnType<typeof setTimeout> }

export interface BetaRunHost {
  deviceId: string
  changed(): void
  describe(agentId: string, sessionId: string): { agentName: string; sessionTitle: string }
  /** One saved value, for this approved run only. */
  release(reference: CredentialReference, key: string, audit: { agentId: string; sessionId: string; requestId: string }): Promise<string>
  /** Why the session may not run commands with saved secrets now (not a chat session, not in Full access, the engine's
   * sandbox on or not readable), or null. */
  refusal(sessionId: string): Promise<string | null>
  /** Whether the owner's password permission rules deny this Agent the use of saved values (a deny or locked deny). */
  denied(caller: RunCaller): Promise<boolean>
  /** A delivery that failed: said out loud, the Agent never heard how its request ended. */
  undelivered(result: RunEnded, error: unknown): void
  /** `started`: called once the command's process is up. */
  execute(command: string, cwd: string, env: Record<string, string>, signal: AbortSignal, started: () => void): Promise<RunOutput>
  /** Tells the Agent how the request ended, with the masked output of a run; ends the request's Ask. */
  deliver(result: RunEnded, output?: RunOutput | { error: string }): Promise<void>
}

/** Which of the credential's values `field` names: `password`, `account` or a field's id. */
function valueKey(item: PasswordItem, field: string | undefined): string | undefined {
  const secrets = item.fields.filter(entry => entry.secret)
  if (field === undefined) return item.hasPassword ? 'password' : secrets.length === 1 ? secrets[0]!.id : undefined
  const named = item.fields.find(entry => entry.name === field)
  if (named) return named.id
  if (item.hasPassword && ['password', '密码'].includes(field)) return 'password'
  return item.maskedAccount && ['account', '账号'].includes(field) ? 'account' : undefined
}

/** A command's output may repeat what it was given: every released value is replaced before anything leaves this process. */
function maskValues(text: string, values: readonly string[]): string {
  return [...values].sort((a, b) => b.length - a.length).reduce((masked, value) => value ? masked.split(value).join('••••') : masked, text)
}

/** Characters of each stream the Agent gets: its start and end, saying how much was left out between. */
const STREAM_CHARS = 10_000
const clipped = (text: string) => text.length <= STREAM_CHARS ? text
  : `${text.slice(0, STREAM_CHARS / 2)}\n…（中间省略 ${text.length - STREAM_CHARS} 个字符）…\n${text.slice(-STREAM_CHARS / 2)}`

/** The saved value each variable takes, for the run and as the card names it. */
function namedValues(items: readonly PasswordItem[], asked: RunInput['secrets']): { sources: Source[]; secrets: PasswordRunRequest['secrets']; origin: string } | { error: string } {
  const sources: Source[] = [], secrets: PasswordRunRequest['secrets'] = []
  let origin = ''
  for (const entry of asked) {
    const item = items.find(candidate => candidate.reference.id === entry.credentialId)
    if (!item) return { error: `No saved credential ${entry.credentialId}; find it with password_credentials.` }
    const key = valueKey(item, entry.field)
    if (!key) return { error: `Name which value ${entry.env} takes with field: ${[...(item.hasPassword ? ['password'] : []), ...item.fields.map(value => value.name)].join(', ')}.` }
    origin ||= item.origin
    sources.push({ env: entry.env, reference: item.reference, key })
    const field = key === 'password' || key === 'account' ? key : item.fields.find(value => value.id === key)!.name
    secrets.push({ env: entry.env, credential: item.name || new URL(item.origin).hostname, credentialId: item.reference.id, field })
  }
  return { sources, secrets, origin }
}

const DENIED = "The owner's password permission rules do not let this Agent use saved values."
/** What is wrong with a request as given, before any saved entry is looked at. Characters are not: the card shows
 * each as it is or as a code (`passwordRunVisible`). A NUL cannot reach a command at all. */
function inputProblem(input: RunInput): string | undefined {
  if (input.command.includes('\0')) return 'A command cannot hold a NUL character.'
  const reserved = input.secrets.find(entry => RUNS_CODE.test(entry.env))
  if (reserved) return `${reserved.env} changes what the command runs; use another env name and refer to it in the command.`
  if (!isAbsolute(input.cwd) || !folder(input.cwd)) return 'cwd must be an existing absolute directory.'
  if (new Set(input.secrets.map(entry => entry.env)).size !== input.secrets.length) return 'Each env name may appear once.'
  return undefined
}
/** Which folder a path is now (its resolved path, device and inode), or null when it is gone or no longer a folder. */
function folder(cwd: string): string | null {
  try { const stat = statSync(cwd); return stat.isDirectory() ? `${realpathSync(cwd)}\0${stat.dev}:${stat.ino}` : null } catch { return null }
}
const invalid = (error: string) => ({ status: 'invalid_request' as const, retry: false, error })

/** password_run: the person allows each run; the values are released into that one process and masked in what comes back. */
export class BetaPasswordRuns {
  private readonly runs = new Map<string, Run>()
  /** Sessions whose request is being checked: their place is taken. */
  private readonly asking = new Set<string>()
  constructor(private readonly host: BetaRunHost) {}
  has(requestId: string): boolean { return this.runs.has(requestId) }
  pending(): PasswordRunRequest[] { return [...this.runs.values()].filter(run => run.status === 'pending').map(run => run.view) }
  /** What the card of an allowed run shows while the command runs. */
  outcomes(): { requestId: string; result: string }[] {
    return [...this.runs.values()].filter(run => run.status === 'running').map(run => ({ requestId: run.view.requestId, result: 'running' }))
  }

  async request(caller: RunCaller, items: readonly PasswordItem[], input: RunInput, remote?: RemoteRun) {
    if (remote && this.runs.has(remote.requestId)) throw new Error('password_run_unavailable')
    // One open request per session: a looping Agent cannot stack requests in front of the person. The session's place is
    // taken before the first wait, so requests made at once cannot all pass this check.
    const open = [...this.runs.values()].find(run => run.status !== 'ended' && run.view.sessionId === caller.sessionId)
    if (open || this.asking.has(caller.sessionId)) return { status: 'busy' as const, retry: false, error: 'This session already has a run waiting; its result arrives as a delivery.' }
    this.asking.add(caller.sessionId)
    try { return await this.ask(caller, items, input, remote) }
    finally { this.asking.delete(caller.sessionId) }
  }

  private async ask(caller: RunCaller, items: readonly PasswordItem[], input: RunInput, remote?: RemoteRun) {
    if (process.platform === 'win32') return { status: 'not_available' as const, retry: false, error: 'password_run is not available on Windows yet.' }
    const refused = await (remote ? remote.refusal(false) : this.host.refusal(caller.sessionId))
    if (refused) return { status: 'not_allowed' as const, retry: false, error: refused }
    if (await this.host.denied(caller)) return { status: 'not_allowed' as const, retry: false, error: DENIED }
    // The card shows the folder the path resolves to, and that is where the command runs.
    const wrong = inputProblem(input)
    if (wrong) return invalid(wrong)
    const cwd = realpathSync(input.cwd)
    const named = namedValues(items, input.secrets)
    if ('error' in named) return invalid(named.error)
    const { sources, secrets, origin } = named
    const requestId = remote?.requestId ?? randomUUID()
    const { agentName, sessionTitle } = remote ?? this.host.describe(caller.agentId, caller.sessionId)
    const view: PasswordRunRequest = { kind: 'run', requestId, origin, agent: caller.agentId, agentName, sessionTitle,
      sessionId: caller.sessionId, deviceId: this.host.deviceId, expiresAt: Date.now() + PENDING_MS, name: input.name, description: input.description, command: input.command, cwd, secrets }
    const run: Run = { view, caller, folder: folder(cwd)!, sources, status: 'pending', abort: new AbortController(),
      ...(remote ? { remote: { ...remote, ended: Promise.withResolvers<RunAnswer>() } } : {}) }
    run.timer = setTimeout(() => this.end(run, 'expired'), PENDING_MS)
    run.timer.unref?.()
    this.runs.set(requestId, run)
    if (!remote) try { await openPasswordRequest(view, () => this.decide(requestId, 'reject'), () => run.status === 'pending', () => this.stop(run)) }
    catch (error) { clearTimeout(run.timer); this.runs.delete(requestId); throw error }
    this.host.changed()
    return { status: 'pending' as const, ...(remote ? { view } : {}) }
  }

  /** The person's answer on the card. `note`: what they wrote with either answer, for the Agent and the card. */
  decide(requestId: string, decision: 'allow_once' | 'reject', note?: string): void {
    const run = this.runs.get(requestId)
    if (!run || run.status !== 'pending') throw new Error('password_run_unavailable')
    clearTimeout(run.timer)
    run.note = note?.trim().slice(0, 2000)
    if (decision === 'reject') return this.end(run, 'rejected')
    run.status = 'running'
    this.host.changed()
    void this.execute(run)
  }

  private remoteRun(requestId: string, sessionId: string) {
    const run = this.runs.get(requestId)
    if (!run?.remote || run.view.sessionId !== sessionId) throw new Error('password_run_unavailable')
    return { run, ended: run.remote.ended.promise }
  }
  /** Answered once the request ends, however it does. */
  ended(requestId: string, sessionId: string): Promise<RunAnswer> { return this.remoteRun(requestId, sessionId).ended }
  /** Turned down where the session is: one already allowed goes on, as its command does. Or the session is gone. */
  endRemote(requestId: string, sessionId: string, decision: 'rejected' | 'invalidated'): void {
    const { run } = this.remoteRun(requestId, sessionId)
    if (decision === 'invalidated') this.stop(run)
    else if (run.status === 'pending') this.end(run, decision)
  }
  /** Nobody may use this run any more (its session or a credential is gone, the vault closed): what waits ends, what runs is
   * stopped with its process group, and a yes just given starts nothing. */
  private stop(run: Run): void {
    if (run.status === 'pending') this.end(run, 'invalidated')
    else if (run.status === 'running') run.abort.abort()
  }

  /** `credentialId`: that credential was edited or deleted, so only the runs using it end; absent: the vault closed. */
  invalidate(credentialId?: string): void {
    for (const run of this.runs.values()) {
      if (!credentialId || run.sources.some(source => source.reference.id === credentialId)) this.stop(run)
    }
  }

  private async execute(run: Run): Promise<void> {
    const { view } = run, values: string[] = []
    let output: RunOutput | { error: string }
    try {
      // The person may have changed the session's tier, turned the sandbox on or denied the Agent while the card waited.
      const refused = await (run.remote ? run.remote.refusal(true) : this.host.refusal(view.sessionId))
      if (refused) throw new Error(refused)
      if (await this.host.denied(run.caller)) throw new Error(DENIED)
      const env = await this.release(run, values)
      if (!run.remote) await passwordRunStarting(view.sessionId, view.requestId)
      // The folder on the card, still the same one: not renamed away, replaced or turned into a link elsewhere. Read after
      // the values are out, right before the command starts: no wait between this check and the start.
      if (folder(view.cwd) !== run.folder) throw new Error('The folder on the card is no longer the same folder; nothing ran.')
      const raw = await this.host.execute(view.command, view.cwd, env, run.abort.signal, () => { run.started = true })
      output = { ...raw, stdout: clipped(maskValues(raw.stdout, values)), stderr: clipped(maskValues(raw.stderr, values)) }
    } catch (error) {
      output = { error: maskValues(error instanceof Error ? error.message : String(error), values) }
    }
    this.end(run, 'allowed', output)
  }

  /** The run's values as its environment; each also goes into `values`, so whatever comes back is masked. */
  private async release(run: Run, values: string[]): Promise<Record<string, string>> {
    const { view } = run, env: Record<string, string> = {}
    for (const source of run.sources) {
      const value = await this.host.release(source.reference, source.key, { agentId: view.agent, sessionId: view.sessionId, requestId: view.requestId })
      values.push(value)
      // A process environment cannot hold one, and the error saying so would quote the value.
      if (value.includes('\0')) throw new Error(`The saved value for ${source.env} contains a NUL character and cannot be passed to a command.`)
      env[source.env] = value
    }
    return env
  }

  private end(run: Run, decision: PasswordRunResult['decision'], output?: RunOutput | { error: string }): void {
    if (run.status === 'ended') return
    clearTimeout(run.timer)
    run.status = 'ended'
    const ended = { decision, ...(run.note ? { note: run.note } : {}), ...(output && 'error' in output && !run.started ? { notRun: true as const } : {}) }
    const result: RunEnded = { request: run.view, ...ended }
    if (run.remote) run.remote.ended.resolve({ ...ended, ...(output ? { output } : {}) })
    else void this.host.deliver(result, output).catch((error: unknown) => this.host.undelivered(result, error))
    this.host.changed()
  }
}
