// @@@device-ssh-target - Operator-scoped, per-device ssh args used only by the desktop when opening a
export function readDeviceSshTarget(config: Record<string, unknown> | null | undefined): string {
  const value = config?.ssh_target
  return typeof value === 'string' ? value.trim() : ''
}
