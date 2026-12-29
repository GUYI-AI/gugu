import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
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

// A cancelled account switch is a decision to stay here, not a failed server probe.
function launchDecision(answer: OwnServerProbe): 'restart' | 'continue' | null {
  if (answer.ok) return 'restart'
  return answer.fault === 'kept' ? 'continue' : null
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
    const decision = origin && launchDecision(await connect(origin))
    if (decision) {
      rmSync(path)
      return decision
    }
    if (!await retry(!origin)) return 'quit'
  }
  return 'continue'
}

/** Finder preserves this editable attribute even when the signed application is otherwise unchanged.
 * Offer a normalized HTTPS domain before contacting it. The receipt belongs to the local user, never the bundle. */
export async function applyMacServerHint(receipt: string, alreadyConnected: boolean,
  readDomain: () => string | null, confirm: (origin: string) => Promise<boolean>,
  connect: (origin: string) => Promise<OwnServerProbe>, retry: (invalid: boolean) => Promise<boolean>): Promise<'continue' | 'restart' | 'quit'> {
  if (existsSync(receipt)) return 'continue'
  const remember = () => {
    mkdirSync(dirname(receipt), { recursive: true, mode: 0o700 })
    writeFileSync(receipt, '', { mode: 0o600, flag: 'wx' })
  }
  if (alreadyConnected) {
    remember()
    return 'continue'
  }
  let confirmed: string | undefined
  for (;;) {
    const raw = readDomain()
    if (raw === null) return 'continue'
    const origin = /^[\p{L}0-9.-]+$/u.test(raw) && /\.\p{L}{2,}$/u.test(raw) && installedOrigin(raw)
    if (origin) {
      if (origin !== confirmed && !await confirm(origin)) {
        remember()
        return 'continue'
      }
      confirmed = origin
      const decision = launchDecision(await connect(origin))
      if (decision) {
        remember()
        return decision
      }
    }
    if (!await retry(!origin)) return 'quit'
  }
}
