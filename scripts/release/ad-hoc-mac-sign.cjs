const { existsSync } = require('node:fs')
const { dockTilePath } = require('../build/mac-dock-tile.cjs')
const { execFile } = require('node:child_process')

function run(command, args) {
  return new Promise((resolve, reject) => {
    execFile(command, args, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(`${command} ${args.join(' ')} failed: ${stderr || stdout || error.message}`))
        return
      }
      resolve()
    })
  })
}

module.exports = async function sign(options) {
  if (process.platform !== 'darwin') return
  const tile = dockTilePath(options.app)
  if (existsSync(tile)) await run('/usr/bin/codesign', ['--force', '--sign', '-', tile])
  await run('/usr/bin/codesign', [
    '--force',
    '--deep',
    '--sign',
    '-',
    options.app,
  ])
  if (existsSync(tile)) await run('/usr/bin/codesign', ['--verify', '--strict', tile])
}
