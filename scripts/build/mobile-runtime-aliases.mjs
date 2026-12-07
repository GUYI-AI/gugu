import { join } from 'node:path'

/**
 * Names the phone agent runtime resolves to its own modules. build-mobile-agent.mjs bundles the runtime with them and
 * vitest's `phone-runtime` project tests it with them, so a test loads what the phone runs.
 * - `@capacitor/core`: the runtime is plain Node on the phone; its plugins are reached through phone-capacitor.mjs.
 * - Pi modules the phone reuses but Pi does not export (runtime/image-preview.mjs).
 */
export const mobileRuntimeAliases = (root, piRoot = join(root, 'apps/mobile/node_modules/@earendil-works/pi-coding-agent')) => ({
  '@capacitor/core': join(root, 'apps/mobile/runtime/phone-capacitor.mjs'),
  ...piInternals(piRoot),
})

export const piInternals = (piRoot) => ({
  '@earendil-works/pi-coding-agent/exif-orientation': join(piRoot, 'dist/utils/exif-orientation.js'),
})
