import { afterEach, expect, it, vi } from 'vitest'
import type { QuestionCardResult } from '@gugu/core/shared/ui/agentCardModels'
import type { AskCardRecord } from '../../../../apps/desktop/electron/session/main/core/asks/ask-cards'
import { createQuestionCardSync } from '../../../../apps/desktop/electron/sessionpage/question-card-sync'

const auth = { userId: 'owner', accessToken: 'token' }
const answers = [{ selected: ['yes'] }, { selected: [], skipped: true as const }]
const card = (extra: Partial<AskCardRecord> = {}): AskCardRecord => ({
  sessionId: 'session', itemId: 'agent-question:message', chatId: 'room', messageId: 'message', ownerUserId: 'owner',
  result: { state: 'answered', answers }, ...extra,
})
const stops: Array<() => void> = []
afterEach(() => { stops.splice(0).forEach(stop => stop()); vi.useRealTimers() })
function rig(records = [card()]) {
  const deps = { auth: vi.fn(async () => auth as typeof auth | null), records: () => records,
    publish: vi.fn(async (_auth: typeof auth, _id: string, result: QuestionCardResult) => ({ ...result, at: '2026-11-19T14:00:00Z' })),
    committed: vi.fn((record: AskCardRecord) => { record.synced = true }), failed: vi.fn(),
  } satisfies Parameters<typeof createQuestionCardSync>[0]
  const sync = createQuestionCardSync(deps)
  stops.push(sync.stop)
  return { deps, sync, records }
}

it('replays a durable resolved card after restart with its exact answers and original message id', async () => {
  const { deps, sync, records } = rig()
  await sync.wake()
  expect(deps.publish).toHaveBeenCalledExactlyOnceWith(auth, 'message', { state: 'answered', answers })
  expect(deps.committed).toHaveBeenCalledExactlyOnceWith(records[0])
  expect(deps.failed).not.toHaveBeenCalled()
})

it.each(['withdrawn', 'discuss'] as const)('publishes %s without fabricated answers', async (state) => {
  const { deps, sync } = rig([card({ result: { state } })])
  await sync.wake()
  expect(deps.publish).toHaveBeenCalledWith(auth, 'message', { state })
})

it('keeps failures in the durable outbox and retries after the backend returns', async () => {
  vi.useFakeTimers()
  const { deps, sync } = rig()
  deps.publish.mockRejectedValueOnce(new Error('offline'))
  await sync.wake()
  expect(deps.committed).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(30_000)
  expect(deps.publish).toHaveBeenCalledTimes(2)
  expect(deps.committed).toHaveBeenCalledTimes(1)
})

it('does not claim a conflicting first result as synchronized', async () => {
  const { deps, sync } = rig()
  deps.publish.mockResolvedValueOnce({ state: 'answered', at: 'now', answers: [{ selected: ['different'] }] })
  await sync.wake()
  expect(deps.committed).not.toHaveBeenCalled()
  expect(deps.failed).toHaveBeenCalledWith(expect.objectContaining({ message: 'Question card already has different answers' }))
})

it('leaves waiting, already synchronized and another owner’s cards alone', async () => {
  const { deps, sync } = rig([card({ result: undefined }), card({ synced: true }), card({ ownerUserId: 'another' })])
  await sync.wake()
  expect(deps.publish).not.toHaveBeenCalled()
})

it('rechecks authentication before publishing and never sends through a replacement account', async () => {
  const { deps, sync } = rig()
  deps.auth.mockResolvedValueOnce(auth).mockResolvedValueOnce({ userId: 'another', accessToken: 'different' })
  await sync.wake()
  expect(deps.publish).not.toHaveBeenCalled()
})

it('notices settlement while a pass is running without creating parallel RPCs', async () => {
  const { deps, sync, records } = rig([card({ result: undefined })])
  const first = sync.wake()
  records[0] = card()
  const second = sync.wake()
  await Promise.all([first, second])
  expect(deps.publish).toHaveBeenCalledTimes(1)
})
