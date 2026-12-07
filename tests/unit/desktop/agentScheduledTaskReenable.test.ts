import { beforeEach, describe, expect, it, vi } from 'vitest'
import { runDueScheduledTasks } from '@gugu/core/cloud/agentScheduledTasks'

// One task row in a fake identity.agent_scheduled_tasks; the select for interval_seconds can be made to fail.
const db = vi.hoisted(() => ({
  row: {} as Record<string, unknown>,
  failRead: false,
  updates: [] as Record<string, unknown>[],
}))

vi.mock('../../../apps/desktop/src/lib/supabase', () => ({
  identityDb: {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => db.failRead
            ? { data: null, error: { message: 'read timed out' } }
            : { data: { interval_seconds: db.row.interval_seconds }, error: null },
        }),
      }),
      update: (patch: Record<string, unknown>) => ({
        eq: async () => {
          db.updates.push(patch)
          Object.assign(db.row, patch)
          return { error: null }
        },
      }),
    }),
  },
}))
vi.mock('../../../apps/desktop/src/lib/chat', () => ({ chatService: {} }))
vi.mock('../../../apps/desktop/src/platform', () => ({ platform: {} }))

import { agentScheduledTaskService } from '../../../apps/desktop/src/lib/agents/agentScheduledTasks'

const HOUR = 3600

beforeEach(() => {
  // Paused a day ago: its next_run_at is long past.
  db.row = {
    id: 't1',
    agent_user_id: 'agent',
    owner_user_id: 'owner',
    chat_id: 'chat',
    prompt: 'p',
    interval_seconds: HOUR,
    enabled: false,
    next_run_at: new Date(Date.now() - 24 * HOUR * 1000).toISOString(),
    last_run_at: null,
  }
  db.failRead = false
  db.updates = []
})

async function fireDue() {
  return runDueScheduledTasks({
    listEnabledTasks: async () => (db.row.enabled ? [db.row as never] : []),
    resolveAgentDeviceId: async () => 'device',
    enqueueAgentDeliver: async () => 'cmd',
    markTaskFired: async () => true,
  }, { ownerUserId: 'owner', nowMs: Date.now(), newMessageId: () => 'm' })
}

describe('re-enabling a paused interval task', () => {
  it('schedules the next run an interval from now, so it does not fire at once', async () => {
    await agentScheduledTaskService.setEnabled('t1', true)
    expect(db.row.enabled).toBe(true)
    expect((await fireDue()).fired).toEqual([])
  })

  it('fails without enabling the task when the interval cannot be read', async () => {
    db.failRead = true
    await expect(agentScheduledTaskService.setEnabled('t1', true)).rejects.toThrow('read timed out')
    expect(db.updates).toEqual([])
    expect((await fireDue()).fired).toEqual([])
  })
})
