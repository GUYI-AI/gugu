import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import type { TranscriptTurn } from '@gugu/session-core/acp'
import { createInventory, handoffRequest } from '../../../../apps/desktop/electron/asset-handoff/inventory'
import { matchesPublishedCopy } from '../../../../apps/desktop/electron/asset-handoff/files'
import { workRecords } from '../../../../apps/desktop/electron/asset-handoff/records'
import { personalSources } from '../../../../apps/desktop/electron/asset-handoff/authority'
import { contribute } from '../../../../apps/desktop/electron/asset-handoff/contribute'

vi.mock('@gugu/edition/main', () => ({ edition: { managedHost: { schema: 'test', memberCapability: 'member_access' } } }))
const offered = vi.hoisted(() => vi.fn(async (_name: string) => true))
vi.mock('@gugu/core/cloud/optionalServices', () => ({ capabilityOffered: offered }))
vi.mock('../../../../apps/desktop/electron/supabase', () => ({ makeChatClient: vi.fn() }))
vi.mock('@gugu/core/cloud/deviceRuntime', () => ({ readCachedDeviceId: async () => 'this' }))
const boundSessions = vi.hoisted(() => vi.fn(async () => new Map([['one', 'local']])))
vi.mock('../../../../apps/desktop/electron/session/main/core/sessionpage/sessionpage-session-agent', () => ({
  boundAgentSessions: boundSessions, sessionOwnedBy: async () => true,
}))
const timeline = vi.hoisted(() => vi.fn())
vi.mock('../../../../apps/desktop/electron/session/main/core/session-timeline/timeline-entries', () => ({ withTimeline: timeline }))
const rpc = vi.hoisted(() => vi.fn())
vi.mock('@gugu/core/cloud/supabase', () => ({ createGuguSupabaseClient: () => ({ rpc }) }))

const owner = { accountId: 'owner', teamId: 'org', memberId: 'staff', memberRevision: 2, deviceId: 'this' }
const agent = { id: 'one', name: 'Spreadsheet', revision: 11 }
const sources = { owner, agents: [agent] }
const file = {
  item_id: randomUUID(), chat_id: 'group', device_id: 'this', filename: 'report.txt',
  size_bytes: 12, sha256: 'a'.repeat(64), updated_at: 'stamp',
}
const turn = (text: string): TranscriptTurn => ({
  id: 'a', seq: 0, initiator: 'user', trigger: { kind: 'owner' },
  items: [{ kind: 'message', role: 'user', text, id: 'm', seq: 0, _meta: { personal: 'never' } }],
})

it.each(['member_access', 'managed_host'])('does not read the account or send a request without %s', async missing => {
  const auth = vi.fn(async () => ({ userId: 'owner', accessToken: 'test' }))
  rpc.mockClear()
  offered.mockImplementation(async name => name !== missing)
  try {
    await expect(personalSources(auth, async () => 'this')).rejects.toThrow('Unavailable')
    expect(auth).not.toHaveBeenCalled()
    expect(rpc).not.toHaveBeenCalled()
  } finally { offered.mockImplementation(async () => true) }
})

it.each(['member_access', 'managed_host', null])('checks capabilities again before uploading when %s disappears', async missing => {
  const request = { ...owner, agentId: agent.id, agentRevision: agent.revision, operationId: randomUUID(), action: 'return' as const }
  rpc.mockReset().mockResolvedValueOnce({ data: { account_id: 'owner', device_id: 'this', team_id: 'org', member_id: 'staff',
    member_revision: 2, agents: [agent] } }).mockResolvedValueOnce({ data: { id: request.operationId, state: 'done' } })
  timeline.mockReset().mockImplementationOnce(async (_session, read) => {
    const value = await read({ getSnapshot: async () => ({ hasOlder: false, turns: [turn('work')] }) })
    offered.mockImplementation(async name => name !== missing)
    return { ok: true, value }
  })
  try {
    expect(await contribute(request, async () => ({ userId: 'owner', accessToken: 'test' }))).toBe(missing ? 'failed' : 'done')
    expect(timeline).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledTimes(missing ? 1 : 2)
    expect(rpc.mock.calls[0][0]).toBe('team_asset_personal')
    if (!missing) expect(rpc.mock.calls[1][0]).toBe('team_asset_contribute')
  } finally {
    rpc.mockReset()
    offered.mockImplementation(async () => true)
  }
})

it('discards the prepared handoff when the agent changes session while reading', async () => {
  const request = { ...owner, agentId: agent.id, agentRevision: agent.revision, operationId: randomUUID(), action: 'return' as const }
  rpc.mockReset().mockResolvedValueOnce({ data: { account_id: 'owner', device_id: 'this', team_id: 'org', member_id: 'staff',
    member_revision: 2, agents: [agent] } })
  timeline.mockReset().mockImplementationOnce(async (_session, read) => {
    const value = await read({ getSnapshot: async () => ({ hasOlder: false, turns: [turn('work')] }) })
    boundSessions.mockResolvedValueOnce(new Map([['one', 'changed']]))
    return { ok: true, value }
  })
  expect(await contribute(request, async () => ({ userId: 'owner', accessToken: 'test' }))).toBe('stale')
  expect(timeline).toHaveBeenCalledTimes(1)
  expect(rpc).toHaveBeenCalledTimes(1)
  expect(rpc.mock.calls[0][0]).toBe('team_asset_personal')
})

it('rejects an account or device mismatch and checks identity again for each service request', async () => {
  const auth = async () => ({ userId: 'owner', accessToken: 'test' })
  let device = 'this'
  const row = { account_id: 'owner', device_id: 'this', team_id: 'org', member_id: 'staff', member_revision: 2, agents: [agent] }
  for (const data of [{ ...row, account_id: 'stranger' }, { ...row, device_id: 'elsewhere' }]) {
    rpc.mockResolvedValueOnce({ data })
    await expect(personalSources(auth, async () => device)).rejects.toThrow()
  }
  rpc.mockResolvedValueOnce({ data: row })
  const selected = await personalSources(auth, async () => device)
  expect(selected.owner).toEqual(owner)
  device = 'switched'
  await expect(selected.accessToken()).rejects.toThrow()
})

it('only exposes local names, expires decisions and rejects replay, injected paths, deletion and stale consent', () => {
  const inventory = createInventory(sources, [file, { ...file, device_id: 'other' }], 5)
  const { agents, files } = inventory.sources
  expect(files).toEqual([{ id: file.item_id, name: file.filename, revision: expect.any(String) }])
  expect(agents[0].can_remove).toBe(false)
  const choice = { id: agent.id, revision: agents[0].revision, action: 'return' as const }
  expect(handoffRequest.safeParse({ action: 'submit', choices: [{ ...choice, path: '/personal' }] }).success).toBe(false)
  expect(() => inventory.consume([{ ...choice, action: 'delete' }])).toThrow()
  const [entry] = inventory.consume([choice])
  expect(() => inventory.consume([choice])).toThrow()
  expect(inventory.current(sources, entry, 6)).toBe(true)
  expect(inventory.current(sources, entry, 300_006)).toBe(false)
  expect(inventory.current({ ...sources, owner: { ...owner, memberRevision: 3 } }, entry, 6)).toBe(false)
  expect(inventory.current({ ...sources, agents: [{ ...agent, revision: 12 }] }, entry, 6)).toBe(false)
})

it('accepts only the explicitly selected published copy and never an original path or newer revision', () => {
  const row = {
    ...file, source: 'local' as const, status: 'ready', file_name: file.filename, content_type: 'text/plain',
    host_account_id: 'owner', host_device_id: 'this', host_project_id: 'device-store',
    relative_path: `.gugu/attachments/${file.sha256.slice(0, 32)}/report.txt`,
  }
  expect(matchesPublishedCopy(file, row, owner)).toBe(true)
  for (const change of [
    { host_root: '/personal' }, { host_project_id: 'legacy' }, { relative_path: '../outside' },
    { updated_at: 'later' }, { size_bytes: 13 }, { host_account_id: 'other' }, { host_device_id: 'elsewhere' },
  ]) expect(matchesPublishedCopy(file, { ...row, ...change }, owner)).toBe(false)
})

it('projects only owner messages and replies, without forwarded content, held metadata or private reasoning', () => {
  const question = turn('work')
  question.items.push({ kind: 'message', role: 'assistant', text: 'answer', id: 'r', seq: 1 })
  expect(workRecords({ hasOlder: false, turns: [
    question, turn('<gugu_delivery route="chat">private</gugu_delivery>'), { ...turn('timer'), trigger: { kind: 'schedule' } },
  ] })).toEqual({ ok: true, records: [{ role: 'user', text: 'work' }, { role: 'assistant', text: 'answer' }] })
})

it('refuses incomplete work, credentials, and oversize UTF-8 JSON as a whole', () => {
  const history = { hasOlder: false, turns: [turn('work')] }
  expect(workRecords({ ...history, hasOlder: true })).toEqual({ ok: false, reason: 'too_large' })
  expect(workRecords({ ...history, olderLost: true })).toEqual({ ok: false, reason: 'stale' })
  expect(workRecords({ ...history, turns: [turn('work'), turn('Bearer unknown')] })).toEqual({ ok: false, reason: 'sensitive' })
  expect(workRecords({ ...history, turns: [turn('文'.repeat(350_000))] })).toEqual({ ok: false, reason: 'too_large' })
})
