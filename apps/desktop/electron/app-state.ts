import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dataPath } from '@gugu/core/local/state/localData'

/** 窗口主题和托盘提示存在 userData；缺文件或半截 JSON 按空读，避免启动循环，I/O 故障照实抛。 */
export function readStateFile(file: string): Record<string, unknown> {
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw error
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch { return {} }
}

export function writeStateFile(file: string, state: Record<string, unknown>): void {
  const temp = `${file}.${process.pid}.tmp` // 同目录原子改名保留中断前的完整状态。
  writeFileSync(temp, JSON.stringify(state), 'utf8')
  renameSync(temp, file)
}

export function createAppState(userData: () => string) {
  const file = () => dataPath(userData(), 'app-state.json')
  return {
    readAppState: () => readStateFile(file()),
    writeAppState: (state: Record<string, unknown>) => writeStateFile(file(), state),
  }
}
