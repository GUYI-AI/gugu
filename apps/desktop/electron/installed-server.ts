import { existsSync, lstatSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { OWN_SERVER_ADDRESS, type OwnServerProbe } from '../shared/own-server'

/** A per-user installer can supply an origin once. No command-line arguments, credentials or paths. */
export function installedServerPath(platform: NodeJS.Platform, local: string | undefined, config: string) {
  const root = platform === 'win32' ? local : platform === 'linux' ? config : undefined
  return root && join(root, 'gugu-partner', 'server.txt')
}

export function installedOrigin(raw: string): string | null {
  const value = raw.trim()
  const parts = /^(?:(https?):\/\/)?([^\s/?#@\\]+)\/?$/i.exec(value)
  if (!parts || !OWN_SERVER_ADDRESS.test(parts[2]!)) return null
  try {
    const url = new URL(parts[1] ? value : 'https://' + value)
    if (url.port === '0' || url.hostname.length > 253 || url.hostname.split('.').some(label =>
      !label || label.length > 63 || label.startsWith('-') || label.endsWith('-'))) return null
    if (url.protocol !== 'https:' && url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') return null
    return url.origin
  } catch { return null }
}

/** A saved choice wins, even if the installer ran again. Consume the hint so leaving the server stays effective. */
export async function applyInstalledServer(path: string, alreadyConnected: boolean,
  connect: (origin: string) => Promise<OwnServerProbe>, retry: (invalid: boolean) => Promise<boolean>): Promise<'continue' | 'restart' | 'quit'> {
  while (existsSync(path)) {
    if (alreadyConnected) {
      rmSync(path)
      break
    }
    const file = lstatSync(path)
    const origin = file.isFile() && file.size <= 1024 && installedOrigin(readFileSync(path, 'utf8'))
    if (origin && (await connect(origin)).ok) {
      rmSync(path)
      return 'restart'
    }
    if (!await retry(!origin)) return 'quit'
  }
  return 'continue'
}
