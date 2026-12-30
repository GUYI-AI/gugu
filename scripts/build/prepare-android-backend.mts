import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolvePackagedBackend } from './packaged-backend.mts'

/** Both native shells use the renderer's environment resolver and public-key checks. */
export function writeAndroidBackend(root: string, env: Record<string, string | undefined>, variant: 'debug' | 'release' = 'debug'): void {
  const directory = path.join(root, 'apps/mobile/android/app/build/generated/account-closure-backend', variant === 'release' ? 'release/assets' : 'assets')
  const output = path.join(directory, 'GuguBackend.json')
  // Never leave the last environment usable after a failed configuration change.
  rmSync(output, { force: true })
  const allowLocalHttp = variant === 'debug' && (env.GUGU_BUILD_DISTRIBUTION?.trim() || 'local') === 'local' &&
    env.GUGU_DB_TARGET === 'local' && env.GUGU_ANDROID_ALLOW_LOCAL_HTTP === '1'
  const configuration = resolvePackagedBackend(root, env, 'Android', allowLocalHttp)
  mkdirSync(directory, { recursive: true })
  const temporary = output + '.tmp'
  writeFileSync(temporary, JSON.stringify(configuration) + '\n', { mode: 0o644 })
  renameSync(temporary, output)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const variant = process.argv[2] ?? 'debug'
    if (variant !== 'debug' && variant !== 'release') throw new Error('Expected Android debug or release')
    writeAndroidBackend(path.resolve(fileURLToPath(new URL('../..', import.meta.url))), process.env, variant)
    console.log('Packaged public Android backend configuration from the renderer environment')
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Android backend preparation failed')
    process.exitCode = 1
  }
}
