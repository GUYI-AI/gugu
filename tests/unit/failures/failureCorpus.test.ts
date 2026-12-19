// @vitest-environment jsdom
// @@@failure-corpus - the failure benchmark (tests/fixtures/failures/corpus.json): every error text Gugu has met or a
// provider documents, fed to the layer that receives it. Each must come out whole where people see it. Turn cases with a
// replay are also answered by replay-provider.mjs as recorded, which is what a real app run is pointed at.
import { spawn, type ChildProcess } from 'node:child_process'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { classifyTurnFailure } from '../../../packages/session-runtime/src/acp-agents/session/turn-failure'
import { redactAll, redactSecrets } from '@gugu/session-shared/logger'
import { deliveryDisclosureMessage } from '@gugu/core/local/agent/agentInboxReader'
import { agentFailureReason } from '@gugu/core/shared/agentQuotaReason'
import { sessionStartFailureLine } from '../../../apps/desktop/src/session/renderer/features/sessions/session-input-failure-copy'
import { failureWords } from '../../../apps/desktop/src/lib/failureWords'
import { MessageLoadFailure } from '../../../apps/desktop/src/components/chat/MessageLoadFailure'
import { readEntries } from '../../../apps/desktop/src/lib/notification-center'
import { createNode, createReactHarness } from '../../support/testHarness'

vi.mock('react-i18next', async original => ({ ...await original<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string) => key }) }))

type Replay = { kind: 'http'; status: number; headers?: Record<string, string>; body: unknown } | { kind: 'stream-cut' } | { kind: 'hang' }
type Case = { id: string; subject: 'turn' | 'session' | 'delivery' | 'read'; provider: string; raw: string | null; trigger: string; replay?: Replay }
const FIXTURES = join(__dirname, '../../fixtures/failures')
const corpus = JSON.parse(readFileSync(join(FIXTURES, 'corpus.json'), 'utf8')) as { cases: Case[] }
const said = (subject: Case['subject']) => corpus.cases.filter((c): c is Case & { raw: string } => c.subject === subject && !!c.raw)

describe('the corpus covers what the benchmark asks for', () => {
  it('every case can be set off: a replay, a route, the network down, or its text fed to its layer', () => {
    expect(corpus.cases.length).toBeGreaterThanOrEqual(70)
    for (const c of corpus.cases) {
      expect(['replay-provider', 'route', 'offline', 'fixture'], c.id).toContain(c.trigger)
      expect(c.raw !== null || c.replay !== undefined, `${c.id} has neither text nor replay`).toBe(true)
    }
    const statuses = new Set(corpus.cases.flatMap(c => c.replay?.kind === 'http' ? [c.replay.status] : []))
    for (const status of [400, 401, 403, 413, 429, 500, 503, 529]) expect(statuses.has(status) || corpus.cases.some(c => c.id.includes(String(status))), String(status)).toBe(true)
    for (const subject of ['turn', 'session', 'delivery', 'read'] as const) expect(said(subject).length, subject).toBeGreaterThan(0)
    for (const provider of ['anthropic', 'openai', 'gateway', 'engine', 'network', 'gugu-server']) expect(corpus.cases.some(c => c.provider === provider), provider).toBe(true)
  })
})

describe('a failed turn says its error whole, in the session and in the chat', () => {
  it.each(said('turn').map(c => [c.id, c] as const))('%s', (_, c) => {
    const { outcome } = classifyTurnFailure({ at: 'prompt', cause: { name: 'RequestError', message: c.raw, code: -32603 } })
    expect(outcome.kind).toBe('error')
    // The session's Failed row: collapsed, the provider's first sentence (`said`, #7103); opened, `detail`, the error whole.
    // Both go to disk with the transcript: the detail through the secret gate, the sentence through the wider log gate
    // (which also masks addresses: 127.0.0.1 shows as [REDACTED_IP]). The JSON-RPC code follows the detail on its own line.
    if (outcome.kind !== 'error') throw new Error(c.id)
    expect(outcome.detail?.split('\ncode=')[0]).toBe(redactSecrets(c.raw.trim()))
    const sentence = outcome.said?.replace(/ \(HTTP \d{3}\)$/, '')
    if (sentence) expect(redactAll(c.raw).includes(sentence), `${c.id}: ${sentence}`).toBe(true)
    const row = deliveryDisclosureMessage({ agentUserId: 'agent', chatId: 'chat', key: c.id, reason: agentFailureReason(c.raw) ?? 'generic', error: c.raw })
    expect(row.content).toBe(c.raw.trim())
  })
})

describe('an engine that will not start or dies says why, as it said it', () => {
  it.each(said('session').map(c => [c.id, c] as const))('%s', (_, c) => {
    expect(sessionStartFailureLine({ message: c.raw }, key => key)).toBe(c.raw.trim())
    const { outcome } = classifyTurnFailure({ at: 'connection-lost', failure: { kind: 'adapter-exit', exitCode: 1, signal: null, message: c.raw } })
    expect(outcome.kind === 'error' && outcome.detail).toBe(redactSecrets(c.raw.trim()))
  })
})

describe('a send that failed says the error as raised', () => {
  it.each(said('delivery').map(c => [c.id, c] as const))('%s', (_, c) => {
    expect(failureWords(new Error(c.raw))).toBe(c.raw)
  })
})

describe('a chat that did not load says why, and the bell keeps it', () => {
  it.each(said('read').map(c => [c.id, c] as const))('%s', async (_, c) => {
    const harness = createReactHarness()
    await harness.render(createNode(MessageLoadFailure, { error: new Error(c.raw), onRetry: async () => undefined, inline: false }))
    expect(harness.container.querySelector('[data-failure-raw]')!.textContent).toBe(c.raw)
    expect(readEntries().some(entry => entry.tone === 'error' && entry.detail === c.raw)).toBe(true)
    harness.cleanup()
  })
})

describe('replay-provider answers each turn case as recorded', () => {
  const port = 39000 + Math.floor(Math.random() * 2000)
  const dir = mkdtempSync(join(tmpdir(), 'failure-replay-'))
  const caseFile = join(dir, 'case')
  let server: ChildProcess
  beforeAll(async () => {
    writeFileSync(caseFile, '')
    server = spawn(process.execPath, [join(FIXTURES, 'replay-provider.mjs'), String(port), join(FIXTURES, 'corpus.json'), caseFile], { stdio: ['ignore', 'pipe', 'inherit'] })
    await new Promise<void>(ready => server.stdout!.once('data', () => ready()))
  })
  afterAll(() => { server.kill() })
  const post = (path: string) => fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"model":"mock-opus"}' })

  it.each(corpus.cases.filter(c => c.replay?.kind === 'http' && c.subject === 'turn').map(c => [c.id, c] as const))('%s', async (_, c) => {
    writeFileSync(caseFile, c.id)
    const replay = c.replay as Extract<Replay, { kind: 'http' }>
    for (const path of ['/v1/messages', '/v1/responses']) {
      const res = await post(path)
      expect(res.status).toBe(replay.status)
      expect(await res.json()).toEqual(replay.body)
    }
  })

  it('a stream case starts answering and the line is cut; with no case armed it answers', async () => {
    writeFileSync(caseFile, 'anth-stream-cut')
    await expect(post('/v1/messages').then(res => res.text())).rejects.toThrow()
    writeFileSync(caseFile, '')
    expect((await post('/v1/messages')).status).toBe(200)
  })
})
