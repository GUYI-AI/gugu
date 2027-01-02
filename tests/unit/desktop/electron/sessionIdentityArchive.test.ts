import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestLocalAgent, isolatedGuguEnv } from '../../../support/deviceRuntimeHarness'
import { archiveAgents, listAgents, updateAgent, writeAgentName } from '@gugu/core'
import { onAgentsSaved } from '@gugu/core/local/state/agents'
import { createSessionpageIdentityHost } from '../../../../apps/desktop/electron/sessionpage/sessionpage-identity-host'

const cloud = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), revision: vi.fn(), detach: vi.fn() }))
const roster = vi.hoisted(() => ({ reads: 0 }))
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  const readFile = ((...args: Parameters<typeof fs.readFile>) => {
    if (String(args[0]).endsWith('agents.json')) roster.reads++
    return fs.readFile(...args)
  }) as typeof fs.readFile
  return { ...fs, readFile, default: { ...fs, readFile } }
})
vi.mock('@gugu/core/cloud/sessionArchival', async importOriginal => ({
  ...await importOriginal<typeof import('@gugu/core/cloud/sessionArchival')>(),
  agentSessionArchivalRevision: cloud.revision, detachAgentSession: cloud.detach,
}))
vi.mock('../../../../apps/desktop/electron/supabase', () => ({
  makeIdentityClient: () => ({ rpc: cloud.rpc, from: cloud.from }),
}))

const receipt = { userId: 'old-agent', removedAt: '2026-10-31T03:00:00Z' }
const auth = { accessToken: 'test-token', refreshToken: '', userId: 'owner' }
type HostDeps = Parameters<typeof createSessionpageIdentityHost>[0]
const host = (env: NodeJS.ProcessEnv, beforeIdentityRemoval?: HostDeps['beforeIdentityRemoval'], overrides?: Partial<HostDeps>) => createSessionpageIdentityHost({
  beforeIdentityRemoval,
  env, getAuth: async () => auth, resolveDeviceId: async () => 'device', privateFolderOf: async () => null, startToBind: async () => {},
  sessionFacts: async () => null, listSessionFacts: async () => [],
  ...overrides,
})
const bind = (env: NodeJS.ProcessEnv, key: string, id = 'old-agent') => createTestLocalAgent(env,
  { gugu_user_id: id }, { cache: { [key]: 'same-task', sessionpage_owner_user_id: 'owner' } })

beforeEach(() => {
  cloud.rpc.mockReset()
  cloud.from.mockReset()
})

describe('shared identity host archival receipt', () => {
  it('resolves the bound identity and current device for a detached archive', async () => {
    const env = await isolatedGuguEnv('gugu-detachment-target-')
    await bind(env, 'emdash_session_id')
    const identity = host(env)
    expect(await identity.detachmentTarget!('other-task')).toBeNull()
    const target = await identity.detachmentTarget!('same-task')
    expect(target).toMatchObject({ userId: 'old-agent', deviceId: 'device' })
    cloud.revision.mockResolvedValueOnce(8)
    expect(await target!.revision()).toBe(8)
    expect(cloud.revision).toHaveBeenCalledWith('old-agent', auth.accessToken)
    const archivedAt = new Date().toISOString()
    const op = { revision: 9, operationId: 'op', archivedAt, intervals: [{ id: 'one', archivedAt, restoredAt: null }] }
    await target!.detach(op, 'archived_at')
    expect(cloud.detach).toHaveBeenCalledWith('old-agent', 'device', auth.accessToken, op, 'archived_at')
  })

  it('waits for admitted state writes before it removes cloud write authority', async () => {
    const env = await isolatedGuguEnv('gugu-runtime-remove-drain-')
    await bind(env, 'emdash_session_id')
    const draining = Promise.withResolvers<(removed: boolean) => void>()
    const settle = vi.fn(), pause = vi.fn(() => draining.promise)
    cloud.rpc.mockResolvedValueOnce({ data: { user_id: receipt.userId, removed_at: receipt.removedAt, remove_social_identity: true }, error: null })
    const operation = host(env, pause).archive('same-task')
    await vi.waitFor(() => expect(pause).toHaveBeenCalledOnce())
    expect(cloud.rpc).not.toHaveBeenCalled()
    draining.resolve(settle)
    await expect(operation).resolves.toEqual(receipt)
    expect(settle).toHaveBeenCalledExactlyOnceWith(true)
  })

  it.each([true,false])('pauses publication before the removal request and settles confirmation=%s',async success=>{
    const env=await isolatedGuguEnv('gugu-panel-remove-race-')
    await bind(env,'emdash_session_id')
    const settled=vi.fn(),pause=vi.fn(()=>settled)
    cloud.rpc.mockImplementationOnce(async()=>{
      expect(pause).toHaveBeenCalledExactlyOnceWith('old-agent')
      expect(settled).not.toHaveBeenCalled()
      return success ? {data:{user_id:receipt.userId,removed_at:receipt.removedAt,remove_social_identity:true},error:null}
        : {data:null,error:{message:'fixture unavailable'}}
    })
    const operation=host(env,pause).archive('same-task')
    if(success) await expect(operation).resolves.toEqual(receipt)
    else await expect(operation).rejects.toThrow('fixture unavailable')
    expect(settled).toHaveBeenCalledExactlyOnceWith(success)
  })

  it('stops the matched publisher for a confirmed remote removal without another archive RPC',async()=>{
    const env=await isolatedGuguEnv('gugu-panel-remote-remove-');await bind(env,'emdash_session_id')
    const settle=vi.fn(),pause=vi.fn(()=>settle)
    await host(env,pause).archive('same-task',receipt)
    expect(pause).toHaveBeenCalledExactlyOnceWith('old-agent')
    expect(settle).toHaveBeenCalledExactlyOnceWith(true)
    expect(cloud.rpc).not.toHaveBeenCalled()
  })

  it('accepts an existing cloud receipt for its actual binding without another write', async () => {
    const env = await isolatedGuguEnv('gugu-archive-receipt-')
    await bind(env, 'emdash_session_id')
    await expect(host(env).archive('same-task', receipt)).resolves.toEqual(receipt)
    expect(cloud.rpc).not.toHaveBeenCalled()
  })

  it('rejects a stale removed receipt after the same task has a replacement identity', async () => {
    const env = await isolatedGuguEnv('gugu-archive-new-binding-')
    await bind(env, 'emdash_session_id', 'new-agent')
    await expect(host(env).archive('same-task', receipt)).rejects.toThrow('no longer matches')
    expect(cloud.rpc).not.toHaveBeenCalled()
  })

  it('gets and validates a receipt through the same archive RPC for an explicit archive', async () => {
    const env = await isolatedGuguEnv('gugu-archive-cloud-write-')
    await bind(env, 'emdash_session_id')
    cloud.rpc.mockResolvedValueOnce({ data: { user_id: receipt.userId, removed_at: receipt.removedAt, remove_social_identity: true }, error: null })
    await expect(host(env).archive('same-task')).resolves.toEqual(receipt)
    expect(cloud.rpc).toHaveBeenCalledExactlyOnceWith('archive_user', { p_user_id: 'old-agent', p_remove_social_identity: true })
    await updateAgent({ guguUserId: 'old-agent' }, { cache: { emdash_session_id: 'same-task', sessionpage_owner_user_id: 'other-owner' } }, env)
    await expect(host(env).archive('same-task', receipt)).rejects.toThrow('no longer matches')
    expect(cloud.rpc).toHaveBeenCalledTimes(1)
  })
})

describe('shared identity host ownership and names', () => {
  it('uses the current owner and real host device for new attachments', async () => {
    const env = await isolatedGuguEnv('gugu-attachment-owner-')
    const getAuth = vi.fn<HostDeps['getAuth']>().mockResolvedValueOnce(null).mockResolvedValue(auth)
    const resolveDeviceId = vi.fn<HostDeps['resolveDeviceId']>().mockResolvedValueOnce(null).mockResolvedValue('actual-device')
    const identityHost = host(env, undefined, { getAuth, resolveDeviceId })
    if (!identityHost.attachmentCreationContext) throw new Error('Missing attachment creation context')
    await expect(identityHost.attachmentCreationContext()).rejects.toThrow('requires an authenticated owner')
    expect(resolveDeviceId).not.toHaveBeenCalled()
    await expect(identityHost.attachmentCreationContext()).rejects.toThrow('requires the actual host device')
    await expect(identityHost.attachmentCreationContext()).resolves.toEqual({ ownerId: 'owner', deviceId: 'actual-device' })
  })

  it('keeps a throttled name pending and adopts the saved cloud name after retrying', async () => {
    const env = await isolatedGuguEnv('gugu-publish-pending-name-')
    await bind(env, 'emdash_session_id')
    await writeAgentName('old-agent', 'Local name', 'local', env)
    const query = {
      update: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn()
        .mockResolvedValueOnce({ data: null, error: { message: 'throttled' }, status: 429 })
        .mockResolvedValueOnce({ data: { display_name: 'Cloud name' }, error: null, status: 200 }),
    }
    cloud.from.mockReturnValue(query)
    const identityHost = host(env)
    await identityHost.publishPendingNames()
    const local = async () => (await listAgents(env, { includeGuests: true })).find((entry) => entry.gugu_user_id === 'old-agent')
    await expect(local()).resolves.toMatchObject({ name: 'Local name', cache: { name_pending: true } })
    await identityHost.publishPendingNames()
    expect(await local()).toMatchObject({ name: 'Cloud name' })
    expect((await local())?.cache?.name_pending).toBeUndefined()
    expect(query.update).toHaveBeenNthCalledWith(1, { display_name: 'Local name' })
    expect(query.update).toHaveBeenNthCalledWith(2, { display_name: 'Local name' })
    expect(query.eq).toHaveBeenCalledWith('owner_user_id', 'owner')
    await identityHost.publishPendingNames()
    expect(query.update).toHaveBeenCalledTimes(2)
  })

  it('does not let a cloud answer asked before a confirmed local rename take the name back (@@@late-cloud-name)', async () => {
    const env = await isolatedGuguEnv('gugu-late-cloud-name-')
    await bind(env, 'emdash_session_id')
    await writeAgentName('old-agent', 'Old name', 'cloud', env)
    const answer = Promise.withResolvers<{ data: unknown; error: null }>()
    const read = { select: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), in: vi.fn(() => answer.promise) }
    cloud.from.mockReturnValue(read)
    const adopting = host(env).adoptCloudNames()
    await vi.waitFor(() => expect(read.in).toHaveBeenCalledOnce())
    await writeAgentName('old-agent', 'New name', 'local', env)
    await writeAgentName('old-agent', 'New name', 'published', env)
    answer.resolve({ data: [{ id: 'old-agent', gugu_number: null, display_name: 'Old name' }], error: null })
    await adopting
    const local = (await listAgents(env, { includeGuests: true })).find((entry) => entry.gugu_user_id === 'old-agent')
    expect(local?.name).toBe('New name')
  })

  // Archiving stops an agent's runtime, not its identity: its name is kept in step like any other's.
  it('adopts a rename made elsewhere of an archived agent', async () => {
    const env = await isolatedGuguEnv('gugu-archived-cloud-name-')
    await bind(env, 'emdash_session_id')
    await writeAgentName('old-agent', 'Old name', 'cloud', env)
    await archiveAgents(agent => agent.gugu_user_id === 'old-agent', env)
    const read = { select: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
      in: vi.fn(async () => ({ data: [{ id: 'old-agent', gugu_number: null, display_name: 'New name' }], error: null })) }
    cloud.from.mockReturnValue(read)
    await host(env).adoptCloudNames()
    const local = (await listAgents(env, { includeGuests: true })).find((entry) => entry.gugu_user_id === 'old-agent')
    expect(local).toMatchObject({ name: 'New name', status: 'archived' })
  })

  it('publishes the pending name of an agent archived before it could be published', async () => {
    const env = await isolatedGuguEnv('gugu-archived-pending-name-')
    await bind(env, 'emdash_session_id')
    await writeAgentName('old-agent', 'Local name', 'local', env)
    await archiveAgents(agent => agent.gugu_user_id === 'old-agent', env)
    const query = { update: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn(async () => ({ data: { display_name: 'Local name' }, error: null, status: 200 })) }
    cloud.from.mockReturnValue(query)
    await host(env).publishPendingNames()
    expect(query.update).toHaveBeenCalledExactlyOnceWith({ display_name: 'Local name' })
    const local = (await listAgents(env, { includeGuests: true })).find((entry) => entry.gugu_user_id === 'old-agent')
    expect(local?.cache?.name_pending).toBeUndefined()
  })

  // Every agent of this computer is asked about at every change: only the renamed ones may cost a roster read or write.
  it.each([0, 3])('adopts %i renames among many agents with at most one locked read and write', async (renamed) => {
    const env = await isolatedGuguEnv('gugu-many-names-')
    const ids = Array.from({ length: 40 }, (_, i) => `agent-${i}`)
    for (const id of ids) await createTestLocalAgent(env, { gugu_user_id: id, name: id },
      { cache: { emdash_session_id: `task-${id}`, sessionpage_owner_user_id: 'owner' } })
    await archiveAgents(() => true, env)
    const answer = ids.map((id, i) => ({ id, gugu_number: null, display_name: i < renamed ? `${id} renamed` : id }))
    cloud.from.mockReturnValue({ select: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
      in: vi.fn(async () => ({ data: answer, error: null })) })
    await listAgents(env)
    roster.reads = 0
    const saved = vi.fn()
    const off = onAgentsSaved(saved)
    try { await host(env).adoptCloudNames() } finally { off() }
    expect({ reads: roster.reads, writes: saved.mock.calls.length }).toEqual(renamed ? { reads: 1, writes: 1 } : { reads: 0, writes: 0 })
    expect((await listAgents(env)).map(agent => agent.name).sort()).toEqual(answer.map(row => row.display_name).sort())
  })
})
