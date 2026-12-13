import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// The identity and profile cells have one writer: imRepository (putIdentity, behind putIdentities and the list
// publication). It is where a removed identity stays removed. Every surface hands it rows; none writes the cells itself.
describe('the identity and profile cells have one writer', () => {
  const root = resolve(process.cwd(), 'apps/desktop/src')
  const files: string[] = []
  const walk = (dir: string) => { for (const name of readdirSync(dir)) { const path = join(dir, name); if (statSync(path).isDirectory()) walk(path); else if (/\.tsx?$/.test(name) && !/\.test\./.test(name)) files.push(path) } }
  walk(root)
  const matching = (pattern: RegExp) => files.filter(path => pattern.test(readFileSync(path, 'utf8'))).map(path => path.slice(root.length + 1))

  it('only imRepository calls the row write', () => {
    expect(matching(/\.putIdentity\(/)).toEqual(['lib/imRepository.ts'])
  })

  it('only imRepository puts rows into the identity and profile stores', () => {
    expect(matching(/put\(\x27(identity|profile)\x27|store: \x27(identity|profile)\x27/)).toEqual(['lib/imRepository.ts'])
  })
})
