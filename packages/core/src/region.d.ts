// Types only: what `@gugu/core/region` exports. Which directory runs is chosen by the build (scripts/region/region.mjs).
// ❌ No tsconfig path to either directory: esbuild reads those, and an entry without the alias would silently take it.
export * from './region-global';
