import { describe, expect, it, vi } from 'vitest'
import { approvedGroupWrites } from '../../../apps/desktop/electron/session/main/core/acp/group-writes'

vi.mock('node:fs/promises', () => ({
  realpath: async (path: string) => path === '/data/alias' ? '/elsewhere' : path,
  stat: async (path: string) => ({ isDirectory: () => path !== '/data/file' }),
}))

describe('extra sandbox writes', () => {
  const project = '/projects/room/current'
  const home = '/Users/member'
  const requested = ['/data/shared', '/data/shared', '/data/unmounted', '/data/alias', '/data/file',
    '/data/private', '/data/hidden/repo', '/data/.keys', '/Users', home, '/', '/projects/room', '/etc/hosts']
  const mounts = requested.filter(path => path !== '/data/unmounted')
  it('intersects local group grants with policy and excludes hidden and redirected directories', async () => {
    expect(await approvedGroupWrites(requested, mounts, project, home, ['/data/private/key', '/data/hidden'])).toEqual(['/data/shared'])
  })
  it('requires the project and the requested directory on the same group', async () => {
    expect(await approvedGroupWrites(requested, ['/data/shared'], project, home, [])).toEqual([])
    expect(await approvedGroupWrites([], mounts, project, home, [])).toEqual([])
  })
})
