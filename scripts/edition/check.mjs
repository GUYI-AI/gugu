// Guards and typechecks one edition: `node scripts/edition/check.mjs apps/desktop/edition`.
// The root tsconfig maps `@gugu/edition/*` to the default edition; this maps it to the one named.
import { spawnSync } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { assertEditionImports, editionDir } from './edition.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const dir = editionDir(process.argv[2] ? { GUGU_EDITION_DIR: process.argv[2] } : process.env)
assertEditionImports(dir)

const base = ts.readConfigFile(resolve(root, 'tsconfig.json'), ts.sys.readFile).config
const project = resolve(root, 'tsconfig.edition.tmp.json')
writeFileSync(project, JSON.stringify({
  extends: './tsconfig.json',
  compilerOptions: { paths: { ...base.compilerOptions.paths, '@gugu/edition/*': [`./${relative(root, dir)}/*`] } },
}))
try {
  const run = spawnSync('pnpm', ['exec', 'tsgo', '--noEmit', '-p', project], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' })
  process.exitCode = run.status ?? 1
} finally {
  rmSync(project, { force: true })
}
