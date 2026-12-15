/**
 * @@@device-kind - A built desktop entry declares its device kind before it loads any of its own chunks: the main process
 * reads the kind while it loads (apps/desktop/electron/device-kind.ts). Source order is not enough, a bundler evaluates a
 * statically imported shared chunk before the entry's own lines, so this reads the built file.
 */
export const DESKTOP_DECLARATION = 'process.env.GUGU_DEVICE_KIND = "desktop"'

export function assertDeclaredBeforeChunks(file: string, code: string): void {
  const declared = code.indexOf(DESKTOP_DECLARATION)
  if (declared < 0) throw new Error(`${file} does not declare the desktop device kind`)
  const chunk = code.search(/require\("\.\//)
  if (chunk >= 0 && chunk < declared) throw new Error(`${file} loads a chunk before it declares the desktop device kind`)
}
