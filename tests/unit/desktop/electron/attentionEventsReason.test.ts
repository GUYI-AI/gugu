import { beforeEach, expect, it, vi } from 'vitest'
import { attentionEvents } from '../../../../apps/desktop/electron/session/main/core/sessions/attention-events'

const host = vi.hoisted(() => ({ events: [] as { seq: number; session_id: string; status: 'error' | 'needs_user' }[], more: false, errors: new Map<string, string>() }))
vi.mock('@main/db/client', () => ({ db: { select: () => ({ from: () => ({ where: () => ({ all: () => [] }) }) }) } }))
vi.mock('@main/core/activity/collector', () => ({ activityJournal: () => ({ attention: () => ({ events: host.events, cursor: host.events.length, more: host.more }) }) }))
vi.mock('@main/core/agent-status/agent-status-writer', () => ({ agentStatusWriter: { currentError: (id: string) => host.errors.get(id) ?? null } }))
vi.mock('../../../../apps/desktop/electron/session/main/core/sessionpage/sessionpage-session-agent', () => ({ agentIdsBySession: async () => new Map<string, string>() }))
vi.mock('../../../../apps/desktop/electron/session/main/core/sessions/session-row-readers', () => ({ listedSessionRows: () => [] }))

const event = (seq: number, session_id: string, status: 'error' | 'needs_user' = 'error') => ({ seq, session_id, status })
const reasons = async () => (await attentionEvents(0)).events.map(item => item.reason)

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
