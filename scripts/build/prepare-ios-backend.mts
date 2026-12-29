import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolvePackagedBackend, type PackagedBackendConfiguration } from './packaged-backend.mts'

export type IOSBackendConfiguration = PackagedBackendConfiguration

export function resolveIOSBackend(root: string, env: Record<string, string | undefined>): IOSBackendConfiguration {
  return resolvePackagedBackend(root, env, 'iOS')
}

export function writeIOSBackend(root: string, env: Record<string, string | undefined>): void {
  const directory = path.join(root, 'apps/mobile/ios/App/App/HostRuntime')
  const output = path.join(directory, 'GuguBackend.json')
  // A failed rebuild must not leave the previous environment looking current.
  rmSync(output, { force: true })
  const configuration = resolveIOSBackend(root, env)
  mkdirSync(directory, { recursive: true })
  const temporary = output + '.tmp'
  writeFileSync(temporary, JSON.stringify(configuration) + '\n', { mode: 0o644 })
  renameSync(temporary, output)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    writeIOSBackend(path.resolve(fileURLToPath(new URL('../..', import.meta.url))), process.env)
    console.log('Packaged public iOS backend configuration from the renderer environment')
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'iOS backend preparation failed')
    process.exitCode = 1
  }
}
