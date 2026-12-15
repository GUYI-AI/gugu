import { expect, it } from 'vitest'
import { identityPlace } from '../../../../apps/desktop/src/session/renderer/features/sidebar/sidebar-identity-place'

it.each([
  ['/home/alice', '/home/alice\\backup/project', '/home/alice\\backup/project'],
  ['/home/alice\\', '/home/alice/project', '/home/alice/project'],
  ['/home/alice/', '/home/alice/work\\notes', '~/work\\notes'],
  ['/home/alice', '/home/alice', '~'],
  ['/', '/work', '/work'],
  ['/home/alice', '/home/alice2/work', '/home/alice2/work'],
  ['C:\\Users\\alice\\', 'C:\\Users\\alice/work', '~/work'],
  ['C:/Users/alice', 'C:/Users/alice\\work', '~\\work'],
  ['\\\\server\\team', '\\\\server\\team\\repo', '~\\repo'],
  ['//server/team', '//server/team\\repo', '~\\repo'],
])('shortens only home descendants on the session card: %s / %s', (home, path, display) => {
  const place = identityPlace({ deviceLabel: 'test', workspacePath: path, projectPath: null, home })
  expect(place.folder).toBe(path)
  expect(place.folderDisplay).toBe(display)
})
