import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { agentFileBoundary, PRIVATE_PERMISSION_STATE_REFUSAL } from '@gugu/core/local/state/agentFileBoundary'

const registrations = vi.hoisted(() => vi.fn<() => Array<{ id: string; paths: string[] }>>())
vi.mock('@gugu/core/local/state/protectedPrivateStorage', async (original) => ({
  ...await original<typeof import('@gugu/core/local/state/protectedPrivateStorage')>(),
  privateStorageBoundaryRegistrations: registrations,
}))

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), 'agent-file-boundary-fixture-'))
  registrations.mockReset()
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

it('indexes explicitly registered state and keeps child and ancestor classifications distinct', async () => {
  const privateRoot = join(root, 'protected')
  const privateFile = join(privateRoot, 'fixture-record')
  const publicRoot = join(root, 'public')
  const publicFile = join(publicRoot, 'fixture-document')
  await mkdir(privateRoot)
  await mkdir(publicRoot)
  await writeFile(privateFile, '')
  await writeFile(publicFile, '')
  registrations.mockReturnValue([{ id: 'fixture', paths: [privateRoot, privateRoot] }])

  const boundary = await agentFileBoundary()

  expect(boundary.roots).toEqual([privateRoot])
  expect(boundary.excludes(privateFile)).toBe(true)
  expect(boundary.excludes(root)).toBe(false)
  expect(boundary.overlaps(root)).toBe(true)
  expect(boundary.overlaps(publicRoot)).toBe(false)
  expect(boundary.excludes(join(root, 'protected-archive'))).toBe(false)
  await expect(boundary.assertIdentity(privateFile)).rejects.toThrow(PRIVATE_PERMISSION_STATE_REFUSAL)
  await expect(boundary.assertIdentity(publicFile)).resolves.toBeUndefined()
  await expect(boundary.assertIdentity(join(publicRoot, 'new-file'))).resolves.toBeUndefined()
  await expect(boundary.assertTree(publicRoot, undefined, true)).resolves.toBeUndefined()
})

it('retains a declared future root before the trusted feature creates it', async () => {
  const future = join(root, 'future-feature')
  registrations.mockReturnValue([{ id: 'fixture', paths: [future] }])

  const boundary = await agentFileBoundary()

  expect(boundary.roots).toEqual([future])
  expect(boundary.excludes(join(future, 'later'))).toBe(true)
  expect(boundary.overlaps(root)).toBe(true)
})

it('reports an unavailable registration without leaking its underlying error details', async () => {
  const sensitive = join(root, 'fixture-registration-details')
  registrations.mockImplementation(() => { throw new Error(sensitive) })

  await expect(agentFileBoundary()).rejects.toThrow(/^Protected private storage is unavailable$/)
})
