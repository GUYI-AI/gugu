// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createReactHarness } from '../../../support/testHarness'

/**
 * A project folder's file beside an App holds that folder's workspace while it is shown. A call that fails (the machine did
 * not answer, its arguments routed nowhere) is that file's failure: said in its place, or — when the file is already gone —
 * logged; ❌ thrown out of the effect's cleanup into the page's error boundary.
 */
const rpc = vi.hoisted(() => ({
  projects: { openProject: vi.fn(), acquireProjectWorkspace: vi.fn(), releaseProjectWorkspace: vi.fn() },
}))
const warn = vi.hoisted(() => vi.fn())
vi.mock('../../../../apps/desktop/src/session/renderer/lib/ipc', async (importOriginal) => ({ ...(await importOriginal<object>()), rpc }))
vi.mock('../../../../apps/desktop/src/session/renderer/utils/logger', () => ({ log: { warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('../../../../apps/desktop/src/session/renderer/features/apps/open-with', () => ({ pickSessionOpener: async () => ({ preview: true }) }))
vi.mock('../../../../apps/desktop/src/session/renderer/features/sessions/workspace-backend/workspace-surface', () => ({ workspaceReachLabel: () => null }))
vi.mock('../../../../apps/desktop/src/session/renderer/features/sessions/file-view/workspace-file-view', () => ({ WorkspaceFileView: () => <div data-testid="preview" /> }))
vi.mock('../../../../apps/desktop/src/session/renderer/features/apps/app-shared-slot', () => ({ AppSharedSlot: () => null }))
const viewer = vi.hoisted(() => ({ open: vi.fn(async () => {}), readRelease: vi.fn() }))
vi.mock('../../../../apps/desktop/src/lib/attachmentBytes', () => ({
  openAttachmentImage: vi.fn(),
  openViewerFromClick: viewer.open,
  workingCopyImageItem: (name: string) => ({ url: '', alt: name, file: { name }, release: viewer.readRelease }),
}))

const { PeekFolderFile } = await import('../../../../apps/desktop/src/session/renderer/features/apps/peek-folder-file')
const { peekStore } = await import('../../../../apps/desktop/src/session/renderer/features/apps/peek-store')
const { appViewStore } = await import('../../../../apps/desktop/src/session/renderer/features/apps/app-view-store')

let h: ReturnType<typeof createReactHarness>
beforeEach(() => {
  h = createReactHarness()
  warn.mockReset()
  rpc.projects.openProject.mockReset().mockResolvedValue({ success: true })
  rpc.projects.acquireProjectWorkspace.mockReset().mockResolvedValue({ success: true })
  rpc.projects.releaseProjectWorkspace.mockReset().mockResolvedValue({ success: true })
})
afterEach(() => h.cleanup())

const target = { kind: 'folder' as const, place: { workspace: 'folder:dev-b/w1' } as never, deviceId: 'dev-b', projectId: 'p1', workspaceId: 'w1', path: 'hello.txt', absolutePath: '/srv/hello.txt', name: 'hello.txt', ask: false }

it('a release that fails when the file closes is logged, and the page stays', async () => {
  rpc.projects.releaseProjectWorkspace.mockRejectedValue(new Error('the arguments point at several machines'))
  await h.render(<PeekFolderFile target={target} tabId="t1" />)
  await vi.waitFor(() => expect(h.container.querySelector('[data-testid="preview"]')).not.toBeNull())
  await act(async () => { await h.render(<div data-testid="closed" />) })
  expect(h.container.querySelector('[data-testid="closed"]')).not.toBeNull()
  await vi.waitFor(() => expect(warn).toHaveBeenCalledWith('[peek] the folder was not let go', expect.objectContaining({ project: 'p1', workspaceId: 'w1' })))
  expect(rpc.projects.releaseProjectWorkspace).toHaveBeenCalledWith('p1', 'w1')
})

it('holding the folder fails: the file says why in its place', async () => {
  rpc.projects.acquireProjectWorkspace.mockRejectedValue(new Error('that machine did not answer'))
  await h.render(<PeekFolderFile target={target} tabId="t1" />)
  await vi.waitFor(() => expect(h.container.textContent).toContain('that machine did not answer'))
  expect(h.container.querySelector('[data-testid="preview"]')).toBeNull()
  expect(rpc.projects.releaseProjectWorkspace).not.toHaveBeenCalled()
})

it('a picture peeked beside an App opens in the image viewer, its folder held until the viewer lets it go', async () => {
  viewer.open.mockClear(); viewer.readRelease.mockClear()
  const picture = { ...target, path: 'shots/a.png', absolutePath: '/srv/shots/a.png', name: 'a.png' }
  peekStore.open(null, 'pic', picture)
  await vi.waitFor(() => expect(viewer.open).toHaveBeenCalledOnce())
  expect(peekStore.of(null, 'pic')).toBeNull()
  expect(rpc.projects.acquireProjectWorkspace).toHaveBeenCalledWith('p1', 'w1')
  expect(rpc.projects.releaseProjectWorkspace).not.toHaveBeenCalled()
  const [items] = viewer.open.mock.calls[0] as unknown as [{ alt: string; release: () => void }[]]
  expect(items.map((item) => item.alt)).toEqual(['a.png'])
  items[0]!.release()
  expect(viewer.readRelease).toHaveBeenCalledOnce()
  expect(rpc.projects.releaseProjectWorkspace).toHaveBeenCalledWith('p1', 'w1')
})

it('a picture whose folder cannot be held is shown beside the App, which says why', async () => {
  viewer.open.mockClear()
  rpc.projects.acquireProjectWorkspace.mockRejectedValue(new Error('that machine did not answer'))
  const picture = { ...target, path: 'shots/b.png', absolutePath: '/srv/shots/b.png', name: 'b.png' }
  peekStore.open(null, 'pic2', picture)
  await vi.waitFor(() => expect(peekStore.of(null, 'pic2')).toEqual(picture))
  expect(viewer.open).not.toHaveBeenCalled()
})

it('a closed peek leaves no slot behind for its page', async () => {
  const token = appViewStore.claim('workspace.file', { tabId: 't3', workspace: 'folder:dev-b/w1', filePath: 'hello.txt', element: document.createElement('div') })
  appViewStore.release('workspace.file', token)
  await h.render(<PeekFolderFile target={target} tabId="t3" />)
  await vi.waitFor(() => expect(h.container.querySelector('[data-testid="preview"]')).not.toBeNull())
  expect(appViewStore.pageOfSlot(null, 't3')).not.toBeNull()
  await act(async () => { await h.render(<div data-testid="closed" />) })
  expect(appViewStore.pageOfSlot(null, 't3')).toBeNull()
})
