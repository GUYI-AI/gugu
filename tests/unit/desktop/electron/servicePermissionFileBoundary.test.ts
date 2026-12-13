import { link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
// @ts-expect-error -- the injectable MCP server is an untyped ESM module.
import { readUploadBytes } from '../../../../apps/desktop/electron/mcp/gugu-im-server.mjs'

const roots: string[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

it('refuses a real hard-linked journal in the chat attachment byte gateway', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gugu-permission-hard-upload-'))
  roots.push(home)
  vi.stubEnv('GUGU_HOME', home)
  const directory = join(home, 'private-service-permissions', 'owner')
  await mkdir(directory, { recursive: true })
  const file = join(directory, 'journal.jsonl')
  const alias = join(home, 'ordinary.txt')
  await writeFile(file, 'private-hard-link-canary')
  await link(file, alias)
  await expect(readUploadBytes('message_send_file', { file_path: alias }, 1024)).rejects.toThrow('protected private storage')
})

it('refuses private state through chat upload bytes, including symlinks', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gugu-permission-upload-'))
  roots.push(home)
  vi.stubEnv('GUGU_HOME', home)
  const directory = join(home, 'private-service-permissions', 'owner')
  await mkdir(directory, { recursive: true })
  const file = join(directory, 'journal.jsonl')
  await writeFile(file, 'private-session-canary')
  const alias = join(home, 'alias.jsonl')
  await symlink(file, alias)
  for (const file_path of [file, alias]) {
    await expect(readUploadBytes('message_send_file', { file_path }, 1024)).rejects.toThrow('protected private storage')
  }
})
