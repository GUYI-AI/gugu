// A folder picked in another machine's folder picker becomes a group mount. Agents in it run in a project whose path that
// host wrote canonical (session-core canonicalPath), and the Folders page matches the two by plain equality: the listing
// must hand back the same spelling, or one folder draws twice (an empty section beside the real one).
import { mkdtemp, mkdir, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { canonicalPath } from '@gugu/session-core/files'
import { listDeviceDirectory } from '@gugu/core/cloud/deviceFs'

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'device-fs-canonical-'))
  await mkdir(join(root, 'real', 'repo'), { recursive: true })
  await symlink(join(root, 'real'), join(root, 'home'), 'dir')
  await symlink(join(root, 'real', 'repo'), join(root, 'link-to-repo'), 'dir')
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

it('lists a folder reached through a link, or spelled with a trailing slash, at the path the host writes projects at', async () => {
  const repo = canonicalPath(join(root, 'real', 'repo'))
  for (const spelling of [join(root, 'link-to-repo'), `${join(root, 'real', 'repo')}/`, `${join(root, 'home')}/repo`]) {
    const listed = await listDeviceDirectory({ path: spelling })
    expect(listed.error).toBeUndefined()
    expect(listed.result?.path).toBe(repo)
  }
})

it('hands back home canonical too, so ~ and its folders still read as home', async () => {
  const listed = await listDeviceDirectory({ path: '~/repo' }, { homedir: () => join(root, 'home') })
  expect(listed.result?.home).toBe(canonicalPath(join(root, 'real')))
  expect(listed.result?.path).toBe(canonicalPath(join(root, 'real', 'repo')))
})

it('still lists the folder when home names no folder (a service user), and then says no home', async () => {
  const listed = await listDeviceDirectory({ path: join(root, 'real', 'repo') }, { homedir: () => join(root, 'no-such-home') })
  expect(listed.error).toBeUndefined()
  expect(listed.result?.path).toBe(canonicalPath(join(root, 'real', 'repo')))
  expect(listed.result && 'home' in listed.result).toBe(false)
})
