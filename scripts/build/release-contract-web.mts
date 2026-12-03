// The native contract is pinned byte for byte. The page replaces only its Node crypto import with the web adapter.
// The desktop renderer's Node shim calls require at startup. Refresh the web copy with this script's --write flag.
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const releaseDir = new URL('../../apps/desktop/src/session/shared/extensions/release/', import.meta.url)
export const RELEASE_CONTRACT_FILE = fileURLToPath(new URL('release-contract.mjs', releaseDir))
export const RELEASE_CONTRACT_WEB_FILE = fileURLToPath(new URL('../../apps/desktop/src/session/renderer/lib/apps/release/release-contract-web.mjs', import.meta.url))

export const NODE_CRYPTO_IMPORT = "import { createHash, createPublicKey, verify } from 'node:crypto';"
export const WEB_CRYPTO_IMPORT =
  "import { createHash, createPublicKey, verify } from './release-crypto-web.ts'; // generated from release-contract.mjs by scripts/build/release-contract-web.mts; only this line differs"

/**
 * The page's contract from the mirrored one: its one `node:crypto` import pointed at release-crypto-web.ts. Refuses a
 * contract that imports anything else (a new import needs a decision on how the page gets it, not a silent copy).
 */
export function webContractFrom(source: string): string {
  const lines = source.split('\n')
  const imports = lines.flatMap((line, at) => (/^\s*(import|export)\b.*\bfrom\s*['"]|\brequire\s*\(|\bimport\s*\(/.test(line) ? [at] : []))
  if (imports.length !== 1 || lines[imports[0]!] !== NODE_CRYPTO_IMPORT) {
    throw new Error(`release-contract.mjs must import exactly \`${NODE_CRYPTO_IMPORT}\` and nothing else; found ${imports.map((at) => `line ${at + 1}`).join(', ') || 'no import'}`)
  }
  lines[imports[0]!] = WEB_CRYPTO_IMPORT
  return lines.join('\n')
}

if (process.argv[1]?.endsWith('release-contract-web.mts')) {
  const expected = webContractFrom(readFileSync(RELEASE_CONTRACT_FILE, 'utf8'))
  if (process.argv.includes('--write')) writeFileSync(RELEASE_CONTRACT_WEB_FILE, expected)
  else if (readFileSync(RELEASE_CONTRACT_WEB_FILE, 'utf8') !== expected) {
    console.error('release-contract-web.mjs is not release-contract.mjs with its crypto import changed; run: node scripts/build/release-contract-web.mts --write')
    process.exitCode = 1
  }
}
