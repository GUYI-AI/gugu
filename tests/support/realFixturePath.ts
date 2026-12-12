import { realpathSync } from 'node:fs'
import { join } from 'node:path'

// Compare only outputs that resolve symlinks. macOS can spell the same temp root /var and /private/var.
export function realFixturePath(root: string, ...parts: string[]): string {
  return realpathSync(join(root, ...parts))
}
