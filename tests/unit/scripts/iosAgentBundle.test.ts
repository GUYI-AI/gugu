import fs from 'node:fs'
import path from 'node:path'
import { build } from 'esbuild'
import { expect, test } from 'vitest'
import { iosAgentBundle, nodeOnlyInputs } from '../../../scripts/build/ios-agent-bundle.mjs'

// No CI job packages iOS, so a Node-only import reached through shared code broke every iOS build silently. Bundle the
// iOS host runtime the way `build-ios-agent.mjs` does and require it to stay free of Node-only inputs.
test('the iOS host runtime bundles without Node-only inputs', async () => {
  const root = path.resolve('.')
  const bootstrap = fs.readFileSync(path.join(root, 'apps/mobile/runtime/ios/bootstrap.js'), 'utf8')
  const built = await build({ ...iosAgentBundle(root, root, bootstrap), write: false, minify: false, logLevel: 'silent' })
  expect(nodeOnlyInputs(Object.keys(built.metafile.inputs))).toEqual([])
}, 120_000)
