/** Argument checks for main-process IPC handlers: a renderer value is checked before any handler acts on it. */
export function requiredIpcString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${field} is required`)
  return value.trim()
}

export function requiredSessionpageLeg(value: unknown): 'acp' | 'tui' {
  if (value === 'acp' || value === 'tui') return value
  throw new Error('surface must be acp or tui')
}

export function requiredSessionpageAgentId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('Agent id 无效，无法解析任务会话')
  }
  return value.trim()
}

export function requiredSessionpageFilePath(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('文件路径无效，无法打开任务文件')
  }
  return value
}
