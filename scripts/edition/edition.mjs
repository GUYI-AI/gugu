// @@@edition — `@gugu/edition` is the one seam between the product shell and an edition. It points at a directory
// that exports `renderer.ts`, `main.ts`, `window.ts` and `shared.ts`; GUGU_EDITION_DIR picks which. An edition may reach the
// product only through `@gugu/edition-api*`: anything else stops the build (assertEditionImports).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))

export const PERSONAL_EDITION_DIR = resolve(ROOT, 'apps/desktop/edition')
export const DEFAULT_EDITION_DIR = PERSONAL_EDITION_DIR

export function editionDir(env = process.env) {
  const dir = env.GUGU_EDITION_DIR ? resolve(ROOT, env.GUGU_EDITION_DIR) : DEFAULT_EDITION_DIR
  for (const entry of ['renderer.ts', 'main.ts', 'shared.ts', 'window.ts']) {
    if (!existsSync(join(dir, entry))) throw new Error(`Edition directory ${dir} has no ${entry}`)
  }
  return dir
}

/** Entries an edition may leave out; the personal one stands in, so the product can add a seam before an edition uses it. */
const OPTIONAL_ENTRIES = ['boot']

export function editionAliases(env = process.env) {
  const dir = editionDir(env)
  const optional = OPTIONAL_ENTRIES.map((name) => [`@gugu/edition/${name}`,
    [join(dir, `${name}.ts`), join(PERSONAL_EDITION_DIR, `${name}.ts`)].find((file) => existsSync(file))])
  // A longer alias comes first: the plain `@gugu/edition` one would claim its sub-paths.
  return {
    ...Object.fromEntries(optional),
    '@gugu/edition-api': resolve(ROOT, 'apps/desktop/edition-api'),
    '@gugu/edition': dir,
  }
}

/** Path aliases that lead into the product. Every other bare specifier is an installed package. */
const PRODUCT_ALIAS = /^(@\/|@gugu\/|@(main|shared|renderer|root|tooling|session-ui|session-chat|session-assets|session-types)(\/|$))/
const EDITION_API = /^@gugu\/edition-api(\/|$)/

function sources(dir) {
  return readdirSync(dir).flatMap((name) => {
    // An edition's tests may reach into the product to set up and mock it; only shipped code is held to the seam.
    if (name === 'node_modules' || name === 'tests') return []
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sources(path)
    return /\.(ts|tsx|mts|js|mjs|css)$/.test(name) && !/\.test\./.test(name) ? [path] : []
  })
}

function specifiers(file) {
  const text = readFileSync(file, 'utf8')
  if (file.endsWith('.css')) return [...text.matchAll(/@(?:import|reference)\s+(?:url\()?['"]([^'"]+)['"]/g)].map((m) => m[1])
  return ts.preProcessFile(text, true, true).importedFiles.map((entry) => entry.fileName)
}

export function editionImportViolations(dir) {
  return sources(dir).flatMap((file) => specifiers(file).filter((spec) => {
    if (spec.startsWith('.')) return !resolve(dirname(file), spec).startsWith(dir + sep)
    if (EDITION_API.test(spec)) return false
    return PRODUCT_ALIAS.test(spec) || spec.startsWith('/')
  }).map((spec) => `${relative(dir, file)}: ${spec}`))
}

export function assertEditionImports(dir) {
  const found = editionImportViolations(dir)
  if (found.length) throw new Error(`An edition may import only @gugu/edition-api, its own files and packages:\n  ${found.join('\n  ')}`)
}

/** Fails the build, in every entry that bundles edition code. */
export function editionGuard(env = process.env) {
  return { name: 'gugu-edition-guard', buildStart() { assertEditionImports(editionDir(env)) } }
}
