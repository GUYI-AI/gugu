import { realpathSync } from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { dropDriveSlash } from '../../../../packages/session-shared/src/canonical-path'
import { safePathSegment, shortHome } from '../../../../apps/desktop/src/session/shared/path-name'
import { normalizeFileTreePath } from '../../../../apps/desktop/src/session/renderer/features/sessions/file-tree/tree-utils'
import { displayPathForChange } from '../../../../apps/desktop/src/session/renderer/features/sessions/diff-view/changes-panel/components/changes-tree-utils'
import { fileUrlToMachinePath, remotePageRoot } from '../../../../apps/desktop/src/session/shared/preview/remote-page-url'
import { resolvePreviewRequest } from '../../../../apps/desktop/src/session/shared/preview/preview-url'
import { resolveWorkspaceResourcePath } from '../../../../apps/desktop/src/session/renderer/lib/editor/workspace-resource-path'
import { filePathKey, isPathInsideWorkspace, resolveWorkspacePath } from '../../../../apps/desktop/src/session/renderer/features/sessions/stores/workspace-path'
import { expandHome } from '../../../../apps/desktop/electron/device-actions/paths'
import { canonicalPath, canonicalPathAsync } from '../../../../packages/session-core/src/files/paths'
import { openedFilePath } from '../../../../packages/session-core/src/acp/models/turns/opened-outputs'
import { FsPort } from '../../../../packages/session-runtime/src/acp-agents/agent-ports/fs-port'
import { TerminalPort } from '../../../../packages/session-runtime/src/acp-agents/agent-ports/terminal-port'

it('rejects reserved device names followed by an extension', () => {
  expect(safePathSegment('CON.txt')).toBe('project')
  expect(safePathSegment('lpt9.log')).toBe('project')
  expect(safePathSegment('console.txt')).toBe('console.txt')
})

it('rejects superscript COM and LPT device names', () => {
  expect(safePathSegment('COM¹')).toBe('project')
  expect(safePathSegment('LPT².txt')).toBe('project')
  expect(safePathSegment('COM³')).toBe('project')
})

it('does not return a portable folder name ending in periods', () => {
  expect(safePathSegment('report...')).toBe('report')
  expect(safePathSegment('...')).toBe('project')
})

it('abbreviates Windows home paths with forward and mixed slashes', () => {
  expect(shortHome('C:/Users/me/code')).toBe('~/code')
  expect(shortHome('C:\\Users/me\\code')).toBe('~\\code')
  expect(shortHome('C:/Users/me')).toBe('~')
})

it('preserves an absolute drive root when normalizing file-tree paths', () => {
  expect(normalizeFileTreePath('C:/')).toBe('C:/')
  expect(normalizeFileTreePath('C:\\')).toBe('C:/')
  expect(normalizeFileTreePath('/')).toBe('/')
})

it('strips filesystem roots once from changes paths', () => {
  expect(displayPathForChange('/src/main.ts', '/')).toBe('src/main.ts')
  expect(displayPathForChange('C:/src/main.ts', 'C:/')).toBe('src/main.ts')
})

it('keeps drive-root workspaces available to remote HTML preview', () => {
  expect(remotePageRoot('C:/')).toEqual({ kind: 'workspace', prefix: 'C:/', segments: [] })
  expect(remotePageRoot('C:\\')).toEqual({ kind: 'workspace', prefix: 'C:/', segments: [] })
})

it('drops the slash a file address puts before a drive, and no other', () => {
  expect(dropDriveSlash('/C:/Users/me/a.md')).toBe('C:/Users/me/a.md')
  expect(dropDriveSlash('/c:\\Users\\me')).toBe('c:\\Users\\me')
  expect(dropDriveSlash('/Users/me/a.md')).toBe('/Users/me/a.md')
  expect(dropDriveSlash('C:/a')).toBe('C:/a')
  expect(dropDriveSlash('/C:')).toBe('/C:')
})

const onWindows = () => vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
afterEach(() => { vi.restoreAllMocks() })

it('canonicalises /C:/… as the drive path on Windows', async () => {
  onWindows()
  const expected = path.join(realpathSync(process.cwd()), 'C:/nowhere/x.txt')
  expect(canonicalPath('/C:/nowhere/x.txt')).toBe(expected)
  expect(await canonicalPathAsync('/C:/nowhere/x.txt')).toBe(expected)
})

it('reads and writes an agent’s /C:/… on the drive on Windows', async () => {
  const fs = { readFile: vi.fn(async () => ''), writeFile: vi.fn(async () => {}), mkdir: vi.fn(async () => undefined) }
  const port = new FsPort({ fs })
  onWindows()
  await port.readTextFile({ sessionId: 's', path: '/C:/ws/a.txt' })
  await port.writeTextFile({ sessionId: 's', path: '/C:/ws/b.txt', content: '' })
  expect(fs.readFile).toHaveBeenCalledWith('C:/ws/a.txt', 'utf8')
  expect(fs.writeFile).toHaveBeenCalledWith('C:/ws/b.txt', '', 'utf8')
  expect(fs.mkdir).toHaveBeenCalledWith('C:/ws', { recursive: true })
})

it('starts an agent’s terminal in /C:/… on the drive on Windows', async () => {
  const create = vi.fn(async () => 'term')
  const port = new TerminalPort({ create } as unknown as ConstructorParameters<typeof TerminalPort>[0])
  onWindows()
  await port.createTerminal('s', 'C:/ws', { sessionId: 's', command: 'ls', cwd: '/C:/ws/sub' }, 'c')
  expect(create).toHaveBeenCalledWith('s', expect.objectContaining({ cwd: 'C:/ws/sub' }))
})

it('takes a device action path /C:/… as the drive path only on Windows', () => {
  expect(expandHome('/C:/x')).toBe(process.platform === 'win32' ? 'C:/x' : '/C:/x')
  onWindows()
  expect(expandHome('/C:/x')).toBe('C:/x')
})

it('the renderer reads /C:/… and C:/… as one file', () => {
  expect(resolveWorkspaceResourcePath({ workspacePath: 'C:/ws', containingFilePath: 'C:/ws/index.html', resourcePath: '/C:/ws/a.png' })).toBe('C:/ws/a.png')
  expect(resolveWorkspacePath('C:/ws', '/C:/ws/a.png')).toBe('C:/ws/a.png')
  expect(isPathInsideWorkspace('C:/ws', '/C:/ws/a.png')).toBe(true)
  expect(filePathKey('/C:/ws/A.png')).toBe(filePathKey('C:\\ws\\a.png'))
})

it('takes the drive path out of file and preview addresses', () => {
  expect(openedFilePath({ kind: 'page', url: 'file:///C:/ws/a.html' })).toBe('C:/ws/a.html')
  expect(fileUrlToMachinePath('file:///C:/ws/a.html')).toBe('C:/ws/a.html')
  expect(resolvePreviewRequest({ kind: 'machine' }, '/C:/ws/a.html')).toBe('C:/ws/a.html')
})
