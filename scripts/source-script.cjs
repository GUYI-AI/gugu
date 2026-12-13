'use strict'
// @@@source-script — the one place the overlay learns where a source-tree script lives. The overlay lands in
// whatever source tree CD checked out, and those trees differ: 0.3.x ships `scripts/<name>.mjs`, dev ships
// `scripts/<name>.mts` (#1182), and after OpenDCAI/gugu#1203 the file sits one folder down (`scripts/build/`, …).
// Every overlay script that imports or requires a source script takes its path from here.
// Drop the `.mjs` candidate once the 0.3.x line no longer ships.
const { existsSync, readdirSync } = require('node:fs')
const path = require('node:path')

const scriptsDir = path.resolve(__dirname, '..', 'scripts')

function sourceScript(name) {
  const dirs = ['', ...readdirSync(scriptsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)]
  const found = dirs.flatMap((dir) => ['.mts', '.mjs'].map((ext) => path.join(scriptsDir, dir, name + ext))).filter((p) => existsSync(p))
  if (found.length !== 1) {
    throw new Error(`source script ${name}: expected exactly one of scripts/[<dir>/]${name}.{mts,mjs}, found ${found.length ? found.map((p) => path.relative(scriptsDir, p)).join(', ') : 'none'}`)
  }
  return found[0]
}

module.exports = { sourceScript }
