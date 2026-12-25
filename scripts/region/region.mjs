// @@@region — which market this build is for. `GUGU_REGION=cn` builds the mainland China edition, unset is the one
// everyone else gets. Each has its own directory and a build takes exactly one, as `@gugu/core/region`. Build time
// only, so whoever runs the app cannot switch it. This is the only place the choice is made.
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const CORE_SRC = fileURLToPath(new URL('../../packages/core/src/', import.meta.url)).replaceAll('\\', '/')
const DIRS = { '': 'region-global', cn: 'region-cn' }

function regionDir(env) {
  const region = env.GUGU_REGION ?? ''
  if (!Object.hasOwn(DIRS, region)) throw new Error(`Unknown GUGU_REGION '${region}' — expected cn or unset`)
  return DIRS[region]
}

/** The China files carry this in a string they use, so that a finished build can be searched for them. */
export const CN_MARK = 'gugu-region-cn'

export function regionAliases(env = process.env) {
  return { '@gugu/core/region': `${CORE_SRC}${regionDir(env)}` }
}

/** Throws when a bundled file belongs to a region this build is not for. `id` may be absolute or repo-relative. */
export function assertRegionInput(id, env = process.env) {
  const own = regionDir(env)
  const path = id.replaceAll('\\', '/')
  const other = Object.values(DIRS).find((dir) => dir !== own && path.includes(`packages/core/src/${dir}/`))
  if (other) throw new Error(`This build (GUGU_REGION='${env.GUGU_REGION ?? ''}') may not contain ${other}: ${id}`)
}

/** Fails the build when anything, directly or through another module, pulls in the other region's directory. */
export function regionGuard(env = process.env) {
  return { name: 'gugu-region-guard', enforce: 'pre', load(id) { assertRegionInput(id, env); return null } }
}

const markedFiles = (dirs) => dirs.filter((dir) => existsSync(dir))
  .flatMap((dir) => readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => readFileSync(file).includes(CN_MARK)))

/**
 * Packaging takes every file in an output directory, and hashed chunks of earlier builds stay there. Empties `dir`
 * before a China build, and before any other build that finds China files in it. Otherwise leaves it alone, so a
 * development instance running from it keeps its files.
 */
export function clearOutputForRegion(dir, env = process.env) {
  if (regionDir(env) === DIRS.cn || markedFiles([dir]).length) rmSync(dir, { recursive: true, force: true })
}

/**
 * Searches what was actually written. The module guard cannot see a file an earlier build left behind, or China text
 * that reached a bundle some other way.
 */
export function assertRegionOutput(dirs, env = process.env) {
  const china = regionDir(env) === DIRS.cn
  const found = markedFiles(dirs)
  if (!china && found.length) throw new Error(`This build (GUGU_REGION unset) contains China edition content:\n  ${found.join('\n  ')}`)
  if (china && !found.length) throw new Error(`GUGU_REGION=cn but nothing in ${dirs.join(', ')} comes from the China directory`)
}
