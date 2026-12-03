import { beforeEach, expect, it, vi } from 'vitest'
import type { CanonicalPath } from '@gugu/session-shared/canonical-path'
import { i18n } from '@/i18n/runtime'
import { archiveUnavailableProjects, projectRecoveryMessage } from '../../../../apps/desktop/src/lib/session/projectRecovery'
import type { UnavailableProject } from '../../../../apps/desktop/src/session/shared/projects'

const { reread, refresh, archive, archived, noteArchived } = vi.hoisted(() => ({
  reread: vi.fn(), refresh: vi.fn(), archive: vi.fn(), archived: new Set<string>(), noteArchived: vi.fn(),
}))
vi.mock('@/lib/replica', () => ({ replica: () => ({ reread, refresh }), useReplica: vi.fn() }))
vi.mock('@/lib/groupAdmin', () => ({ currentGroupAdmin: async () => ({ archive }) }))
vi.mock('@/session/renderer/lib/ipc', () => ({ rpcOn: vi.fn() }))
vi.mock('@/lib/archivedGroupsRead', () => ({
  readArchivedGroups: () => archived, subscribeArchivedGroups: vi.fn(), noteGroupArchived: noteArchived,
}))

const project = (id: string, chatId: string): UnavailableProject => ({ id, chatId, name: id, path: `/missing/${id}` as CanonicalPath })
beforeEach(() => { vi.resetAllMocks(); archived.clear() })

it('rejects a changed folder before archiving and keeps its specific recovery message', async () => {
  const confirmed = project('one', 'room')
  reread.mockResolvedValueOnce([{ ...confirmed, path: '/moved' }])
  const result = archiveUnavailableProjects([confirmed])
  await expect(result).rejects.toThrow('unavailable projects changed after confirmation')
  await expect(result.catch(projectRecoveryMessage)).resolves.toBe(i18n.t('projectRecovery.stateChanged', { ns: 'messaging' }))
  expect(archive).not.toHaveBeenCalled()
  expect(projectRecoveryMessage(new Error('group_recovery_requires_topic_evidence'))).toBe(i18n.t('projectRecovery.incompleteHistory', { ns: 'messaging' }))
})

it('archives each group once and skips groups already archived', async () => {
  const entries = [project('one', 'room'), project('two', 'room'), project('three', 'older')]
  reread.mockResolvedValueOnce(entries)
  archived.add('older')
  await archiveUnavailableProjects(entries)
  expect(archive).toHaveBeenCalledExactlyOnceWith('room')
  expect(noteArchived).toHaveBeenCalledExactlyOnceWith('room', true)
  expect(refresh).toHaveBeenCalledOnce()
})
