import { createHash, randomUUID } from 'node:crypto'
import { link, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWriteText } from '@gugu/core'
import type { TaskPayer, TaskPayerStore } from '@gugu/edition-api/contract/main'
import { FundingError } from './funding-error'
import { homePath } from '@gugu/core/local/state/localData'

/** Every field the candidate names must match; what was recorded about that payer later does not count against it. */
function samePayer(recorded: TaskPayer, candidate: TaskPayer) {
  return Object.entries(candidate).every(([field, value]) => recorded[field] === value)
}

/** Secret-free task ownership survives ticket settlement and app restarts. A new account cannot fund an old task. */
export function createTaskPayerStore(home: string): TaskPayerStore {
  const directory = homePath(home, 'task-funding')
  const path = (taskId: string) => join(directory, `${createHash('sha256').update(taskId).digest('hex')}.json`)
  async function read(taskId: string): Promise<TaskPayer | null> {
    let raw: string
    try { raw = await readFile(path(taskId), 'utf8') }
    catch (cause) { if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return null; throw cause }
    const row = JSON.parse(raw) as TaskPayer
    if (row.version !== 1 || row.taskId !== taskId || typeof row.actorUserId !== 'string' || typeof row.kind !== 'string') throw new FundingError('identity_required')
    return row
  }
  return {
    read,
    async reserve(payer) {
      await mkdir(directory, { recursive: true, mode: 0o700 })
      const candidate = `${path(payer.taskId)}.${randomUUID()}.tmp`
      await writeFile(candidate, JSON.stringify(payer), { flag: 'wx', mode: 0o600 })
      try { await link(candidate, path(payer.taskId)); return payer }
      catch (cause) { if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause }
      finally { await rm(candidate, { force: true }) }
      const existing = await read(payer.taskId)
      if (!existing || !samePayer(existing, payer)) throw new FundingError('identity_required')
      return existing
    },
    async update(taskId, next) {
      await atomicWriteText(path(taskId), JSON.stringify(next(await read(taskId))))
    },
  }
}
