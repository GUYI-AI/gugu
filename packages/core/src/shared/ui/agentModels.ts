export function normalizeAgentDisplayName(displayName: string): string {
  const name = displayName.trim()
  if (!name) throw new Error('Agent display name is required')
  return name
}

export function normalizeAgentProjectPath(projectPath: string | null | undefined, invalidPathMessage = 'Choose an absolute working folder on the device.'): string | null {
  const path = projectPath?.trim() || ''
  if (!path) return null
  if (!isAbsoluteProjectPath(path)) {
    throw new Error(invalidPathMessage)
  }
  return path
}

function isAbsoluteProjectPath(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) || /^\\\\[^\\]+\\[^\\]+/.test(path)
}
