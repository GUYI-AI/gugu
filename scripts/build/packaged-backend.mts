import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import {
  assertNoLegacyEnvLocal, checkBuildEnv, decodeJwtClaims, envFileOrder, parseEnvFile,
  registryFileFor, resolveBuildEnv, selectTargetEnv,
} from './build-env-preflight.mts'

type NativePlatform = 'iOS' | 'Android'

export interface PackagedBackendConfiguration { version: 1; supabaseUrl: string; anonKey: string }

/** Uses the renderer's existing environment precedence; never exports a whole env or Session. */
export function resolvePackagedBackend(
  root: string,
  env: Record<string, string | undefined>,
  platform: NativePlatform,
  allowLocalHttp = false,
): PackagedBackendConfiguration {
  assertNoLegacyEnvLocal(root)
  const read = (name: string) => {
    const file = path.join(root, name)
    return existsSync(file) ? parseEnvFile(readFileSync(file, 'utf8')) : null
  }
  const target = env.GUGU_DB_TARGET
  const selection = target ? selectTargetEnv({ target, registryValues: read(registryFileFor(target)), shellEnv: env })
    : { injected: {}, errors: [] }
  if (selection.errors.length) throw new Error(`${platform} backend environment selection failed. Check the selected environment and its public connection fields.`)
  const resolved = resolveBuildEnv({
    processEnv: { ...env, ...selection.injected },
    envFiles: envFileOrder(env.GUGU_BUILD_MODE || 'production').map(name => ({ name, values: read(name) ?? {} })),
  })
  if (checkBuildEnv({ ...resolved, target }).errors.length) {
    throw new Error(`${platform} backend does not match the renderer environment. Run build-env-preflight for diagnostics.`)
  }
  return publicBackend(resolved.renderer.url.value, resolved.renderer.anonKey.value, platform, allowLocalHttp)
}

function publicBackend(
  supabaseUrl: string,
  anonKey: string,
  platform: NativePlatform,
  allowLocalHttp: boolean,
): PackagedBackendConfiguration {
  const invalid = () => new Error(`Invalid packaged ${platform} backend configuration`)
  if (!URL.canParse(supabaseUrl)) throw invalid()
  const url = new URL(supabaseUrl)
  if (url.username || url.password || url.search || url.hash || anonKey.length > 16384 || /[\r\n]/.test(anonKey)) throw invalid()
  // Match Android's GuguAgentHostPolicy, including the emulator's host-loopback alias.
  const local = platform === 'Android' && allowLocalHttp && url.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]', '10.0.2.2'].includes(url.hostname)
  if (url.protocol !== 'https:' && !local) {
    if (platform === 'Android' && url.protocol === 'http:') {
      throw new Error('Android requires an HTTPS backend. HTTP is limited to local debug builds using a loopback address, GUGU_DB_TARGET=local and GUGU_ANDROID_ALLOW_LOCAL_HTTP=1.')
    }
    throw invalid()
  }
  // These bytes ship to every device. A service-role or human access token must never enter the App.
  if (!anonKey.startsWith('sb_publishable_') && decodeJwtClaims(anonKey)?.role !== 'anon') {
    throw new Error(`${platform} backend requires a public anon or publishable key`)
  }
  return { version: 1, supabaseUrl, anonKey }
}
