export function mobileRuntimeResolver(root: string): Promise<{
  source: string
  piRoot: string
  alias: {
    '@capacitor/core': string
    '@earendil-works/pi-coding-agent/exif-orientation': string
  }
}>
