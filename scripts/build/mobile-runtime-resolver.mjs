import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { regionAliases } from '../region/region.mjs'

/** These names are bundled by esbuild but are not public Node exports. Both
 * the APK bundle and its Node contract tests must use the same mapping. */
export async function mobileRuntimeResolver(root) {
  const source = join(root, 'apps/mobile/runtime')
  const piRoot = await realpath(join(root, 'apps/mobile/node_modules/@earendil-works/pi-coding-agent'))
  return { source, piRoot, alias: {
    ...regionAliases(),
    '@capacitor/core': join(source, 'phone-capacitor.mjs'),
    '@earendil-works/pi-coding-agent/exif-orientation': join(piRoot, 'dist/utils/exif-orientation.js'),
  } }
}
