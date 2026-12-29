import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

// The installer owns the machine's shortcuts and icon. A team switch only changes the contents of a window.
export interface InstalledLook { name: string; icon: string }

export function windowsLook(local: string): InstalledLook | null {
  const dir = join(local, 'gugu-partner')
  if (!existsSync(dir)) return null
  const files = readdirSync(dir, { withFileTypes: true }).filter(f => f.isFile() && /^.+\.ico$/i.test(f.name))
  if (!files.length) return null
  if (files.length !== 1) throw new Error('Expected one distributor icon')
  return { name: files[0].name.slice(0, -4), icon: join(dir, files[0].name) }
}
