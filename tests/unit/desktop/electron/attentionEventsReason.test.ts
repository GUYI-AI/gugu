import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { recordReapedAgents } from '@gugu/core'
import { attentionEvents } from '../../../../apps/desktop/electron/session/main/core/sessions/attention-events'

const host = vi.hoisted(() => ({ events: [] as { seq: number; session_id: string; status: 'error' | 'needs_user' }[], more: false, errors: new Map<string, string>(), roster: new Map<string, string>() }))
vi.mock('@main/db/client', () => ({ db: { select: () => ({ from: () => ({ where: () => ({ all: () => [] }) }) }) } }))
vi.mock('@main/core/activity/collector', () => ({ activityJournal: () => ({ attention: () => ({ events: host.events, cursor: host.events.length, more: host.more }) }) }))
vi.mock('@main/core/agent-status/agent-status-writer', () => ({ agentStatusWriter: { currentError: (id: string) => host.errors.get(id) ?? null } }))
vi.mock('../../../../apps/desktop/electron/session/main/core/sessionpage/sessionpage-session-agent', () => ({ agentIdsBySession: async () => host.roster }))
vi.mock('../../../../apps/desktop/electron/session/main/core/sessions/session-row-readers', () => ({ listedSessionRows: () => [] }))

const event = (seq: number, session_id: string, status: 'error' | 'needs_user' = 'error') => ({ seq, session_id, status })
const reasons = async () => (await attentionEvents(0)).events.map(item => item.reason)

let home: string
beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'gugu-attention-')); vi.stubEnv('GUGU_HOME', home); host.roster = new Map() })
afterEach(async () => { vi.unstubAllEnvs(); await rm(home, { recursive: true, force: true }) })
beforeEach(() => { host.more = false; host.errors = new Map([['limited', "You've hit your 5-hour limit"], ['odd', 'something else broke']]) })

it('says why on the newest error of a session still stopped on it, and nothing it cannot tell', async () => {
  host.events = [event(1, 'limited'), event(2, 'limited'), event(3, 'limited', 'needs_user'), event(4, 'odd'), event(5, 'recovered')]
  expect(await reasons()).toEqual([null, 'fiveHourQuota', null, null, null])
})

it('says none while a newer error of the session may still follow', async () => {
  host.events = [event(1, 'limited')]
  host.more = true
  expect(await reasons()).toEqual([null])
})

it('names the agent of a session whose identity was removed, and the present one of a session restored since', async () => {
  const removed = (gugu_user_id: string, conversation_id: string) => ({ gugu_user_id, conversation_id, name: gugu_user_id, reaped_at: '2026-12-25T04:20:00.000Z' })
  await recordReapedAgents([removed('first', 'archived'), removed('second', 'archived'), removed('old', 'restored')])
  host.roster = new Map([['restored', 'user:new']])
  host.events = [event(1, 'archived'), event(2, 'restored'), event(3, 'never-had-one')]
  expect((await attentionEvents(0)).events.map(item => item.agentUserId)).toEqual(['second', 'new', null])
})
