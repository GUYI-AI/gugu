import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

type Count = { file: string; count: number }
type RuleCount<Rule extends string = string> = Count & { rule: Rule }
export const ruleCountKey = (entry: RuleCount): string => `${entry.rule}\0${entry.file}`

/** NEW rejects growth. STALE identifies the reductions that prune must record. */
export function compareCountBaseline<Entry extends Count>(
  actual: Entry[], baseline: Entry[], keyOf: (entry: Entry) => string,
) {
  const actualByKey = new Map(actual.map(entry => [keyOf(entry), entry.count]))
  const baselineByKey = new Map(baseline.map(entry => [keyOf(entry), entry.count]))
  const added = actual.map(entry => ({ ...entry, baselineCount: baselineByKey.get(keyOf(entry)) ?? 0 }))
    .filter(entry => entry.count > entry.baselineCount)
  const stale = baseline.map(entry => ({ ...entry, actualCount: actualByKey.get(keyOf(entry)) ?? 0 }))
    .filter(entry => entry.count > entry.actualCount)
  return { added, stale }
}

export function validateCountBaseline<Rule extends string>(
  parsed: unknown, file: string, rules: Iterable<Rule>, field: 'rule' | 'counter' = 'rule',
): RuleCount<Rule>[] {
  if (!Array.isArray(parsed)) throw new Error(`${file}: baseline must be a JSON array`)
  const known = new Map<string, Rule>(Array.from(rules, rule => [rule, rule]))
  const seen = new Set<string>()
  return parsed.map((entry, index) => {
    const at = `${file}[${index}]`
    if (!entry || typeof entry !== 'object') throw new Error(`${at}: entry must be an object`)
    const rule = known.get(entry[field])
    if (!rule) throw new Error(`${at}: unknown ${field} ${JSON.stringify(entry[field])}`)
    if (typeof entry.file !== 'string' || !entry.file) throw new Error(`${at}: missing file`)
    if (!Number.isInteger(entry.count) || entry.count < 1) throw new Error(`${at}: count must be a positive integer`)
    const row = { rule, file: entry.file, count: entry.count }
    const key = ruleCountKey(row)
    if (seen.has(key)) throw new Error(`${at}: duplicate entry for ${rule} ${entry.file}`)
    seen.add(key)
    return row
  })
}

export function readCountBaseline<Rule extends string>(
  file: string, root: string, rules: Iterable<Rule>, field?: 'rule' | 'counter',
) {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(resolve(root, file), 'utf8'))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw new Error(`baseline not found: ${file}`)
    throw new Error(`${file}: invalid JSON: ${String(error)}`)
  }
  return validateCountBaseline(parsed, file, rules, field)
}

export function writeCountBaseline(file: string, entries: Count[]): void {
  writeFileSync(file, `${JSON.stringify(entries, null, 2)}\n`)
}
