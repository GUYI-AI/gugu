import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The host-derived reach of a tools program; consent and launch share the manifest qualification. */
export interface ProgramConfinement { fsWrite: string[]; hosts: string[]; declaredHosts: readonly string[] }
export const CONFINE_HOSTS_ENV = 'GUGU_APP_NETWORK_HOSTS';

/** Reads what the person can; writes by real path, as launched. */
export function confinedNodeArgs(confine: ProgramConfinement): string[] {
  return ['--permission', '--allow-worker', '--disable-warning=SecurityWarning', '--allow-fs-read=*',
    ...confine.fsWrite.map((dir) => `--allow-fs-write=${realpathSync(dir)}`)];
}
export function confinedEnv(confine: ProgramConfinement): Record<string, string> {
  return { NODE_OPTIONS: '', [CONFINE_HOSTS_ENV]: JSON.stringify({ granted: confine.hosts, declared: confine.declaredHosts }), TMPDIR: join(realpathSync(confine.fsWrite[0]!), '.tmp') };
}

/** Confined tools descriptors contain file arguments only: their MCP runtime and tools module. */
export function confinedLaunch(confine: ProgramConfinement, preload: string, args: string[], cwd: string): { args: string[]; cwd: string; env: Record<string, string> } {
  const at = realpathSync(preload);
  const dataDir = realpathSync(confine.fsWrite[0]!);
  return {
    args: [...confinedNodeArgs(confine), '--import', pathToFileURL(at).href, ...args.map((arg) => realpathSync(arg))],
    cwd: realpathSync(cwd),
    env: { ...confinedEnv(confine), GUGU_EXTENSION_DATA_DIR: dataDir },
  };
}
