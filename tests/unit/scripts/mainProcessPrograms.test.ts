import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '../../..')
const { files, gates } = createRequire(import.meta.url)('../../../scripts/checks/main-process-programs.cjs') as {
  files: string[]
  gates: { name: string; importNames: string[] }[]
}

/** The program starters a file imports by value. */
function starters(file: string): string[] {
  const source = readFileSync(resolve(root, file), 'utf8')
  return gates.flatMap(({ name, importNames }) =>
    [...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)]
      .filter((found) => found[2] === name)
      .flatMap((found) => found[1].split(',').map((item) => item.trim().split(/\s+as\s+/)[0]))
      .filter((item) => importNames.includes(item)))
}

describe('main-process files that start a program themselves', () => {
  it('lists each file once, and only while it still starts one', () => {
    expect(new Set(files).size).toBe(files.length)
    expect(files.filter((file) => !existsSync(resolve(root, file)) || starters(file).length === 0)).toEqual([])
  })
})
