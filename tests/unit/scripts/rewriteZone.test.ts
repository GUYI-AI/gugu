import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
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
    expect(blocks(HEAD).get('untouched')!.text).toBe(blocks(BASE).get('untouched')!.text)
    expect(blocks(HEAD).get('Holder.read')!.text).toBe(blocks(BASE).get('Holder.read')!.text)
  })
})

describe('judge', () => {
  test('a zone block that stayed the same and is not kept fails; rewritten, removed and kept ones pass', () => {
    expect(check({ zone: ['f.ts'], keep: [
      { block: 'f.ts#kept', why: 'its contract is unchanged' },
      { block: 'f.ts#untouched', why: 'reads the same input' },
      { block: 'f.ts#LIMIT', why: 'the same budget' },
      { block: 'f.ts#Holder', why: 'the class itself stays' },
      { block: 'f.ts#Holder.read', why: 'reads as before' },
    ] })).toMatchObject({ unchanged: [], errors: [] })
    expect(check({ zone: ['f.ts'], keep: [] }).unchanged).toEqual(['f.ts#untouched', 'f.ts#kept', 'f.ts#Holder', 'f.ts#Holder.read', 'f.ts#LIMIT'])
  })

  test('keeping a class keeps its own text, not its members', () => {
    expect(check({ zone: ['f.ts#Holder'], keep: [{ block: 'f.ts#Holder', why: 'the class itself stays' }] }).unchanged).toEqual(['f.ts#Holder.read'])
  })

  test('a removed member and a rewritten one pass; an unchanged one fails unless kept', () => {
    expect(check({ zone: ['f.ts#Holder'], keep: [{ block: 'f.ts#Holder.read', why: 'reads as before' }] }).unchanged).toEqual(['f.ts#Holder'])
    expect(check({ zone: ['f.ts#Holder.held', 'f.ts#Holder.write'], keep: [] }).unchanged).toEqual([])
  })

  test('a kept block may change', () => {
    expect(check({ zone: ['f.ts#rewritten'], keep: [{ block: 'f.ts#rewritten', why: 'allowed to stay' }] })).toMatchObject({ unchanged: [], errors: [] })
  })

  test('only the zone is held to it', () => {
    expect(check({ zone: ['f.ts#rewritten', 'f.ts#removed'], keep: [] })).toMatchObject({ unchanged: [], errors: [] })
  })

  test('a file gone from the head has every block removed', () => {
    expect(judge({ pr: 1, zone: ['f.ts'], keep: [] }, read({ 'f.ts': BASE }), read({}))).toMatchObject({ unchanged: [], errors: [] })
  })

  test('a comment added inside a block is not a rewrite', () => {
    const head = HEAD.replace('return 2 + b', 'return 2').replace('{ return 2 }', '{\n    // Two, as before.\n    return 2 /* still */\n  }')
    expect(check({ zone: ['f.ts#rewritten'], keep: [] }, head).unchanged).toEqual(['f.ts#rewritten'])
  })

  test('a block moved to a touched file, or renamed, is not a rewrite; one already there on the base is no evidence', () => {
    const base = read({ 'f.ts': BASE, 'g.ts': 'function three() { return 3 }\n' })
    const zone = { pr: 1, zone: ['f.ts#removed', 'f.ts#Holder.held'], keep: [] }
    expect(judge(zone, base, read({ 'f.ts': HEAD, 'g.ts': 'function three() { return 3 }\n' }), ['f.ts', 'g.ts']))
      .toMatchObject({ unchanged: [], errors: [] })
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
      { blocks: ['f.ts#kept'], why: 'one reason for several' } as never,
      { block: 'f.ts#missing', why: 'again' },
    ] }).errors).toEqual([
      'f.ts#missing: no such block on the base',
      'f.ts#missing: not in the zone',
      'f.ts#untouched: says why it stays',
      'f.ts#untouched: not in the zone',
      'f.ts: a whitelist entry names a block (path#Name)',
      '{"blocks":["f.ts#kept"],"why":"one reason for several"}: a whitelist entry names one block, with its own why',
      'f.ts#missing: kept twice',
      'f.ts#missing: no such block on the base',
      'f.ts#missing: not in the zone',
      'f.ts#nothing: no such block on the base',
      'g.ts: not on the base',
    ])
  })

  // Dot's counterexamples (review of a7dedeaa): layout that read as a change, content that read as layout, and renames.
  const one = (base: string, head: string, touched: string[] = []) =>
    judge({ pr: 1, zone: ['f.ts'], keep: [] }, read({ 'f.ts': base }), read({ 'f.ts': head }), touched).unchanged

  test('an array folded onto several lines, with a trailing comma, is not a rewrite', () => {
    expect(one('export const LIST = [1, 2, 3]\n', 'export const LIST = [\n  1,\n  2,\n  3,\n];\n')).toEqual(['f.ts#LIST'])
    expect(one('export const LIST = [ 1, 2 ]\n', 'export const LIST = [1, 2]\n')).toEqual(['f.ts#LIST'])
  })

  test('a string that only changed its quotes is not a rewrite', () => {
    expect(one("export const NAME = 'session'\n", 'export const NAME = "session"\n')).toEqual(['f.ts#NAME'])
  })

  test('a string whose content changed only in whitespace is a rewrite', () => {
    expect(one("export const GAP = 'a b'\n", "export const GAP = 'a  b'\n")).toEqual([])
    expect(one('export const LINE = `a ${1} b`\n', 'export const LINE = `a ${1}\nb`\n')).toEqual([])
    expect(one('export const LINE = `a b`\n', 'export const LINE = `a\nb`\n')).toEqual([])
  })

  test('a tagged template is compared by its raw text, interpolated or not', () => {
    expect(one('export const RAW = String.raw`a\\nb`\n', 'export const RAW = String.raw`a\nb`\n')).toEqual([])
    expect(one('export const RAW = String.raw`a\\nb${1}`\n', 'export const RAW = String.raw`a\nb${1}`\n')).toEqual([])
    expect(one('export const RAW = String.raw`a b`\n', 'export const RAW = String.raw`a b`;\n')).toEqual(['f.ts#RAW'])
  })

  test('overlapping zone entries hold each block once', () => {
    expect(judge({ pr: 1, zone: ['f.ts', 'f.ts#kept', 'f.ts#Holder'], keep: [] }, read({ 'f.ts': BASE }), read({ 'f.ts': HEAD })).checked)
      .toBe(judge({ pr: 1, zone: ['f.ts'], keep: [] }, read({ 'f.ts': BASE }), read({ 'f.ts': HEAD })).checked)
  })

  test('a recursive function renamed with its own call, in place or moved, is not a rewrite', () => {
    const base = 'export function count(n: number): number { return n ? count(n - 1) + 1 : 0 }\n'
    const renamed = 'export function tally(n: number): number { return n ? tally(n - 1) + 1 : 0 }\n'
    expect(one(base, renamed, ['f.ts'])).toEqual(['f.ts#count → f.ts#tally'])
    expect(judge({ pr: 1, zone: ['f.ts'], keep: [] }, read({ 'f.ts': base }), read({ 'f.ts': '', 'g.ts': renamed }), ['f.ts', 'g.ts']).unchanged)
      .toEqual(['f.ts#count → g.ts#tally'])
    // A member calling itself through `this`, moved to another class under another name.
    const member = (cls: string, name: string) => `export class ${cls} { ${name}(n: number): number { return n ? this.${name}(n - 1) : 0 } }\n`
    expect(judge({ pr: 1, zone: ['f.ts#A.walk'], keep: [] }, read({ 'f.ts': member('A', 'walk') }), read({ 'f.ts': 'export class A {}\n', 'g.ts': member('B', 'step') }), ['f.ts', 'g.ts']).unchanged)
      .toEqual(['f.ts#A.walk → g.ts#B.step'])
    // A name that only looks like the block's own is not bound to it: the changed call is a rewrite.
    expect(one(base, 'export function tally(n: number): number { return n ? count(n - 1) + 1 : 0 }\n', ['f.ts'])).toEqual([])
  })
})

describe('main', () => {
  const dirs: string[] = []
  afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
  const script = resolve(__dirname, '../../../scripts/checks/rewrite-zone.mts')

  test('a block moved into a file whose path is not ASCII is found', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rewrite-zone-test-'))
    dirs.push(dir)
    const write = (file: string, text: string) => { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), text) }
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir, encoding: 'utf8' })
    git('init', '-q')
    write('src/f.ts', 'export function moved(n: number) { return n * 2 }\nexport function stays() { return 1 }\n')
    git('add', '-A')
    git('commit', '-qm', 'base')
    write('src/f.ts', 'export function stays() { return 2 }\n')
    write('src/时间线/搬家.ts', 'export function moved(n: number) { return n * 2 }\n')
    write('scripts/checks/rewrite-zone.json', JSON.stringify({ pr: 1, zone: ['src/f.ts'], keep: [] }))
    git('add', '-A')
    git('commit', '-qm', 'head')
    const run = spawnSync(process.execPath, [script, '--base', 'HEAD^'], { cwd: dir, encoding: 'utf8' })
    expect(run.status).toBe(1)
    expect(run.stderr).toContain('1 of 2 block(s)')
    expect(run.stderr).toContain('src/f.ts#moved → src/时间线/搬家.ts#moved')
  })
})
