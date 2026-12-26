import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** What each App this build ships is, by content: `{ [id]: sha256 }`. A start leaves an App alone that is installed from the same content (preinstalled-apps.ts). */
export function preinstalledAppDigests(root: string): Record<string, string> {
  return Object.fromEntries(readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name: id }) => {
    const hash = createHash('sha256')
    const files = readdirSync(join(root, id), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name)).sort()
    for (const file of files) hash.update(`${file.slice(root.length)}\0`).update(createHash('sha256').update(readFileSync(file)).digest())
    return [id, hash.digest('hex')]
  }))
}
