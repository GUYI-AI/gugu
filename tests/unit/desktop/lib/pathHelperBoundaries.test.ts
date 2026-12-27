import { expect, it } from 'vitest'
import { dropDriveSlash } from '../../../../packages/session-shared/src/canonical-path'
import { safePathSegment, shortHome } from '../../../../apps/desktop/src/session/shared/path-name'
import { normalizeFileTreePath } from '../../../../apps/desktop/src/session/renderer/features/sessions/file-tree/tree-utils'
import { displayPathForChange } from '../../../../apps/desktop/src/session/renderer/features/sessions/diff-view/changes-panel/components/changes-tree-utils'
import { remotePageRoot } from '../../../../apps/desktop/src/session/shared/preview/remote-page-url'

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
