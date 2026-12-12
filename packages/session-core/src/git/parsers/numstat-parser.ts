export type Numstat = Map<string, { additions: number; deletions: number }>

export function parseNumstat(stdout: string): Numstat {
  const map: Numstat = new Map()
  const nul = stdout.includes('\0')
  const records = nul ? stdout.split('\0') : stdout.split('\n')
  for (let i = 0; i < records.length; i++) {
    const line = records[i]
    if (!line) continue
    const [addStr, delStr, ...pathParts] = line.split('\t')
    let filePath = pathParts.join('\t')
    if (nul && pathParts.length === 1 && pathParts[0] === '') {
      i += 2
      filePath = records[i]
    }
    if (!filePath) continue
    const current = map.get(filePath) ?? { additions: 0, deletions: 0 }
    current.additions += Number.parseInt(addStr, 10) || 0
    current.deletions += Number.parseInt(delStr, 10) || 0
    map.set(filePath, current)
  }
  return map
}
