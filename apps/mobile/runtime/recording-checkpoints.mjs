import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

/** Stored under the phone runtime's private directory, with no source audio or filename. */
export function recordingCheckpoints(directory) {
  const scope = proof => join(directory, digest([proof.ownerId, proof.epoch, proof.target]))
  return {
    async list(proof) {
      const folder = scope(proof)
      const names = await readdir(folder).catch(error => { if (error.code === 'ENOENT') return []; throw error })
      return Promise.all(names.filter(name => /^[0-9a-f]{64}\.json$/.test(name)).map(async name => JSON.parse(await readFile(join(folder, name), 'utf8'))))
    },
    async save(proof, row) {
      const folder = scope(proof)
      await mkdir(folder, { recursive: true, mode: 0o700 })
      const path = join(folder, `${digest(row.sourceId)}.json`)
      const temporary = `${path}.${randomUUID()}.tmp`
      await writeFile(temporary, JSON.stringify(row), { mode: 0o600, flag: 'wx', flush: true })
      await rename(temporary, path)
    },
  }
}
