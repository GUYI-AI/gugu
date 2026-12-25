export function joinRemotePath(...parts: string[]): string {
  return parts.join('/').replace(/\/{2,}/g, '/');
}
