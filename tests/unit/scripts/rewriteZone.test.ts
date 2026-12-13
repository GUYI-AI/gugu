import { describe, expect, test } from 'vitest'
import { blocks, judge, type Manifest } from '../../../scripts/checks/rewrite-zone.mts'

const BASE = `import { a } from './a'
export function untouched() { return 1 }
export function rewritten() { return 2 }
export function removed() { return 3 }
export function kept() { return 4 }
export class Holder extends Base {
  private held = new Map<string, number>()
  read(): number { return 5 }
  write(): void {}
}
export const LIMIT = 64
`

const HEAD = `import { a } from './a'
import { b } from './b'
export class Holder extends Base {
  write(): void { this.flush() }
  read(): number { return 5 }
}
// Moved and reformatted, with a comment above: still the same.
export   function untouched() {
  return 1
}
export function rewritten() { return 2 + b }
export function kept() { return 4 }
export const LIMIT = 64
`

const read = (files: Record<string, string>) => (file: string) => files[file] ?? null

function check(manifest: Omit<Manifest, 'pr'>, head = HEAD) {
  return judge({ pr: 1, ...manifest }, read({ 'f.ts': BASE }), read({ 'f.ts': head }))
}

describe('blocks', () => {
  test('top-level declarations and class members, known by name; imports are not blocks', () => {
    expect([...blocks(BASE).keys()]).toEqual(['untouched', 'rewritten', 'removed', 'kept', 'Holder', 'Holder.held', 'Holder.read', 'Holder.write', 'LIMIT'])
  })

  test('moving, reformatting and a comment above leave the text the same', () => {
    expect(blocks(HEAD).get('untouched')).toBe(blocks(BASE).get('untouched'))
    expect(blocks(HEAD).get('Holder.read')).toBe(blocks(BASE).get('Holder.read'))
  })
})

describe('judge', () => {
  test('a zone block that stayed the same and is not kept fails; rewritten, removed and kept ones pass', () => {
    expect(check({ zone: ['f.ts'], keep: [
      { blocks: ['f.ts#kept', 'f.ts#untouched'], why: 'their contract is unchanged' },
      { block: 'f.ts#LIMIT', why: 'the same budget' },
      { block: 'f.ts#Holder', why: 'the class itself stays' },
    ] })).toEqual({ unchanged: [], errors: [] })
    expect(check({ zone: ['f.ts'], keep: [] }).unchanged).toEqual(['f.ts#untouched', 'f.ts#kept', 'f.ts#Holder', 'f.ts#Holder.read', 'f.ts#LIMIT'])
  })

  test('a removed member and a rewritten one pass; an unchanged one fails unless kept', () => {
    expect(check({ zone: ['f.ts#Holder'], keep: [{ block: 'f.ts#Holder.read', why: 'reads as before' }] }).unchanged).toEqual(['f.ts#Holder'])
    expect(check({ zone: ['f.ts#Holder.held', 'f.ts#Holder.write'], keep: [] }).unchanged).toEqual([])
  })

  test('a kept block may change', () => {
    expect(check({ zone: ['f.ts#rewritten'], keep: [{ block: 'f.ts#rewritten', why: 'allowed to stay' }] })).toEqual({ unchanged: [], errors: [] })
  })

  test('only the zone is held to it', () => {
    expect(check({ zone: ['f.ts#rewritten', 'f.ts#removed'], keep: [] })).toEqual({ unchanged: [], errors: [] })
  })

  test('a file gone from the head has every block removed', () => {
    expect(judge({ pr: 1, zone: ['f.ts'], keep: [] }, read({ 'f.ts': BASE }), read({}))).toEqual({ unchanged: [], errors: [] })
  })

  test('a comment added inside a block is not a rewrite', () => {
    const head = HEAD.replace('return 2 + b', 'return 2').replace('{ return 2 }', '{\n    // Two, as before.\n    return 2 /* still */\n  }')
    expect(check({ zone: ['f.ts#rewritten'], keep: [] }, head).unchanged).toEqual(['f.ts#rewritten'])
  })

  test('a block moved to a touched file, or renamed, is not a rewrite; one already there on the base is no evidence', () => {
    const base = read({ 'f.ts': BASE, 'g.ts': 'function three() { return 3 }\n' })
    const zone = { pr: 1, zone: ['f.ts#removed', 'f.ts#Holder.held'], keep: [] }
    expect(judge(zone, base, read({ 'f.ts': HEAD, 'g.ts': 'function three() { return 3 }\n' }), ['f.ts', 'g.ts']))
      .toEqual({ unchanged: [], errors: [] })
    const moved = 'function three() { return 3 }\nexport function gone() {\n  return 3\n}\nclass Keeper { private stash = new Map<string, number>() }\n'
    expect(judge(zone, base, read({ 'f.ts': HEAD, 'g.ts': moved }), ['f.ts', 'g.ts']).unchanged)
      .toEqual(['f.ts#removed → g.ts#gone', 'f.ts#Holder.held → g.ts#Keeper.stash'])
    expect(judge(zone, base, read({ 'f.ts': HEAD, 'g.ts': moved }), ['f.ts']).unchanged).toEqual([])
  })

  test('a wrong manifest fails loudly', () => {
    expect(check({ zone: ['f.ts#nothing', 'g.ts'], keep: [
      { block: 'f.ts#missing', why: 'x' },
      { block: 'f.ts#untouched', why: ' ' },
      { block: 'f.ts', why: 'whole file' },
    ] }).errors).toEqual([
      'f.ts#missing: no such block on the base',
      'f.ts#missing: not in the zone',
      'f.ts#untouched: says why it stays',
      'f.ts#untouched: not in the zone',
      'f.ts: a whitelist entry names a block (path#Name)',
      'f.ts#nothing: no such block on the base',
      'g.ts: not on the base',
    ])
  })
})
