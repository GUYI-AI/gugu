// dependency-cruiser settings for scripts/checks/arch-ratchet.mts: the import graph only. The ratchet computes layer
// violations and cycles from the graph itself, so no dependency-cruiser rule runs here.
module.exports = {
  forbidden: [],
  options: {
    doNotFollow: { path: ['node_modules'] },
    exclude: {
      path: [
        '(^|/)node_modules/',
        '(^|/)dist(-electron)?/',
        '(^|/)__generated__/',
        '^apps/desktop/preinstalled-apps/',
        '^apps/desktop/session-tooling/node-deps/',
        '^apps/mobile/(android|ios)/',
        '^examples/',
      ],
    },
    // Keep imports that are used only as types, so a type-level dependency is still seen; the ratchet drops
    // `import type` and type-only edges itself.
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
    combinedDependencies: true,
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      mainFields: ['module', 'main', 'types', 'typings'],
      extensions: ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.d.ts', '.json'],
    },
    skipAnalysisNotInRules: true,
  },
}
