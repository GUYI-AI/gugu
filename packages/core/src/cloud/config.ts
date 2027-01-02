// Supabase connection is resolved from the environment first. A *shipped* build may also bake the
// PUBLIC live config (URL + anon JWT, both public) at build time so a CLI-only install can cold-start
// (gugu login) without first running the desktop — see #34 friction report (bootstrap deadlock). The
// "no hardcoded fallback" intent of #398/#399 is preserved for SOURCE/dev runs: the bake is injected
// by the build (esbuild/vite `define`), so a from-source run with no env still fails loudly rather
// than silently pointing at a wrong/stale database. Env always overrides the baked default.
//
//   - Renderer & electron-main (Vite builds): import.meta.env.VITE_SUPABASE_*
//   - Node (terminal, scripts, agent runtime): process.env.GUGU_SUPABASE_*
//     (also accepts VITE_* so a single .env.local works for node tooling too)
//   - Shipped build fallback: the baked backend record (backend.ts; empty in source → fail loud).
//
// The anon key is a public JWT; the service-role key still lives outside git.

import { builtBackend } from './backend'
import { ownServer } from './ownServer'

function readSupabaseEnv(viteKey: string, nodeKey: string): string | undefined {
  // Plain Node module evaluation: import.meta.env is absent.
  let value = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.[viteKey]
  if (!value && typeof process !== 'undefined' && process.env) {
    value = process.env[nodeKey] || process.env[viteKey]
  }
  return value && value.length > 0 ? value : undefined
}

/** The backend this build was compiled for, whatever server the app is on. */
export function builtInSupabaseUrl(): string | undefined {
  return readSupabaseEnv('VITE_SUPABASE_URL', 'GUGU_SUPABASE_URL') ?? builtBackend().url
}

export function getSupabaseUrl(): string {
  const url = ownServer()?.url ?? builtInSupabaseUrl()
  if (!url) {
    throw new Error(
      'Supabase URL is not configured. Set VITE_SUPABASE_URL (renderer/electron) or ' +
        'GUGU_SUPABASE_URL (node). There is no hardcoded fallback by design.'
    )
  }
  return url
}

export function getSupabaseAnonKey(): string {
  const anonKey =
    ownServer()?.anonKey ?? readSupabaseEnv('VITE_SUPABASE_ANON_KEY', 'GUGU_SUPABASE_ANON_KEY') ?? builtBackend().anonKey
  if (!anonKey) {
    throw new Error(
      'Supabase anon key is not configured. Set VITE_SUPABASE_ANON_KEY (renderer/electron) or ' +
        'GUGU_SUPABASE_ANON_KEY (node). There is no hardcoded fallback by design.'
    )
  }
  return anonKey
}
