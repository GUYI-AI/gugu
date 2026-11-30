import { beforeEach, expect, it, vi } from 'vitest'
import type { Device } from '@gugu/core/shared/types/chat'
import { attachPhoneProjectFolder } from '../../../../apps/desktop/src/mobile/chat/attachPhoneProjectFolder'
const host = vi.hoisted(() => ({ projects: { inspectProjectPath: vi.fn(), createProject: vi.fn(), bindProjectToGroup: vi.fn(), listProjectFolders: vi.fn(), ensureProjectGroup: vi.fn(), unbindProjectGroup: vi.fn(), deleteProject: vi.fn() }, sessions: { getSessionsForProject: vi.fn() } }))
vi.mock('@/mobile/partners/projectRpc', () => ({ projectRpcOn: () => host }))
const device = { device_id: 'target' } as Device
beforeEach(() => {
  vi.clearAllMocks()
  host.projects.inspectProjectPath.mockResolvedValue({ isDirectory: true })
  host.projects.createProject.mockResolvedValue({ success: true, data: { id: 'local-project' } })
  host.projects.bindProjectToGroup.mockResolvedValue({ success: true, data: {} })
  host.projects.listProjectFolders.mockResolvedValue({ success: true, data: [{ workspaceId: 'folder', projectId: 'local-project', path: '/work' }] })
  host.sessions.getSessionsForProject.mockResolvedValue([])
})
it('attaches the first folder to the existing group without asking a nonexistent representative project for a new group', async () => {
  const result = await attachPhoneProjectFolder({ project: { chatId: 'existing-group', rowId: 'existing-group', name: 'Group', memberIds: [], folders: [], homeOf: () => undefined }, devices: [device], device, path: '/work', confirmMerge: vi.fn() })
  expect(result?.folder.workspaceId).toBe('folder')
  expect(host.projects.ensureProjectGroup).not.toHaveBeenCalled()
  expect(host.projects.bindProjectToGroup).toHaveBeenCalledExactlyOnceWith('local-project', 'existing-group')
})
