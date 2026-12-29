import { createHash } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEVICE_STORE, type FileRevision } from '@gugu/core/shared/fileResolver'
import { carryKeptFiles } from '../../../../apps/desktop/electron/account-process/kept-files-carry'
import { heldRevisionBySha, rememberProjectFile } from '../../../../apps/desktop/electron/heldFileRecords'

const linking = vi.hoisted(() => ({ refused: false }))
vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual, link: async (from: string, to: string) => {
    if (linking.refused) throw Object.assign(new Error('cross-device link'), { code: 'EXDEV' })
    return actual.link(from, to)
  } }
})

let root: string, machine: string, account: string
const warn = vi.fn()
const exists = (file: string) => access(file).then(() => true, () => false)
const copy = (home: string, revision: FileRevision) => join(home, 'project-files', revision.relative_path!)

/** A file as a window kept it before: its bytes and its record under `home`. */
async function kept(home: string, owner: string, item: string, content: string, name = `${item}.txt`) {
  const sha256 = createHash('sha256').update(content).digest('hex')
  const revision: FileRevision = { source: 'local', item_id: item, chat_id: 'group', file_name: name, content_type: 'text/plain',
    size_bytes: content.length, sha256, host_account_id: owner, host_device_id: 'device', host_project_id: DEVICE_STORE,
    relative_path: `.gugu/attachments/${sha256}/${name}` }
  await mkdir(join(home, 'project-files', '.gugu', 'attachments', sha256), { recursive: true })
  await writeFile(copy(home, revision), content)
  await rememberProjectFile(revision, owner, { GUGU_HOME: home })
  return revision
}
const carry = () => carryKeptFiles(machine, account, 'owner', warn)

beforeEach(async () => {
  linking.refused = false; warn.mockReset()
  root = await mkdtemp(join(tmpdir(), 'gugu-kept-carry-')); machine = join(root, 'machine'); account = join(root, 'account')
  await mkdir(machine); await mkdir(account)
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

describe('files a window kept move into the account home', () => {
  it.each([false, true])('moves this account\'s copies and records, once (hard links refused: %s)', async refused => {
    linking.refused = refused
    const file = await kept(machine, 'owner', 'one', 'first')
    const theirs = await kept(machine, 'other', 'two', 'second')
    await expect(carry()).resolves.toEqual({ moved: 1, left: 0 })
    expect(await readFile(copy(account, file), 'utf8')).toBe('first')
    expect(await exists(copy(machine, file))).toBe(false)
    expect(await heldRevisionBySha(file.sha256!, 'owner', 'device', { GUGU_HOME: account })).toMatchObject({ item_id: 'one' })
    expect(await exists(copy(machine, theirs))).toBe(true)
    expect(await exists(copy(account, theirs))).toBe(false)
    await expect(carry()).resolves.toEqual({ moved: 0, left: 0 })
    expect(warn).not.toHaveBeenCalled()
  })

  it('leaves a copy another account\'s records also name', async () => {
    const mine = await kept(machine, 'owner', 'one', 'shared', 'same.txt')
    await kept(machine, 'other', 'two', 'shared', 'same.txt')
    await expect(carry()).resolves.toEqual({ moved: 1, left: 0 })
    expect(await readFile(copy(account, mine), 'utf8')).toBe('shared')
    expect(await exists(copy(machine, mine))).toBe(true)
  })

  it('keeps what the account home already has, and moves a file only the account\'s own record names', async () => {
    const both = await kept(machine, 'owner', 'one', 'first')
    await kept(account, 'owner', 'one', 'first')
    // Sent before accounts had their own processes: the record was carried then, the copy was not.
    const older = await kept(machine, 'owner', 'two', 'older')
    await writeFile(join(machine, 'held-files.json'), '{}')
    await rememberProjectFile(older, 'owner', { GUGU_HOME: account })
    await expect(carry()).resolves.toEqual({ moved: 2, left: 0 })
    expect(await readFile(copy(account, both), 'utf8')).toBe('first')
    expect(await readFile(copy(account, older), 'utf8')).toBe('older')
    expect(await exists(copy(machine, older))).toBe(false)
  })

  it('replaces a half-written file at the copy\'s path before the old copy goes', async () => {
    const file = await kept(machine, 'owner', 'one', 'first')
    await mkdir(join(account, 'project-files', '.gugu', 'attachments', file.sha256!), { recursive: true })
    await writeFile(copy(account, file), 'fir')
    await expect(carry()).resolves.toEqual({ moved: 1, left: 0 })
    expect(await readFile(copy(account, file), 'utf8')).toBe('first')
    expect(await exists(copy(machine, file))).toBe(false)
  })

  it('leaves a copy it cannot move and moves it at a later start', async () => {
    const file = await kept(machine, 'owner', 'one', 'first')
    await writeFile(join(account, 'project-files'), 'in the way')
    await expect(carry()).resolves.toEqual({ moved: 0, left: 1 })
    expect(warn).toHaveBeenCalledOnce()
    expect(await readFile(copy(machine, file), 'utf8')).toBe('first')
    await rm(join(account, 'project-files'))
    await expect(carry()).resolves.toEqual({ moved: 1, left: 0 })
    expect(await readFile(copy(account, file), 'utf8')).toBe('first')
  })
})
