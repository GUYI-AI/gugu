import { join } from 'node:path';
import { OPENCODE_FAMILY_FULL_ACCESS_AGENT } from './opencode-family-permission-config';

/**
 * The model-catalog probe of the opencode family (opencode, mimocode) runs `--pure`: without external plugins.
 *
 * Before it answers `initialize`, OpenCode resolves every npm plugin named in the user's config and installs the ones
 * not yet in its cache (`~/.cache/opencode/packages`), printing nothing meanwhile. On a slow or blocked network that
 * took minutes (measured 2026-11-30: opencode 1.19.6 cold-installing one plugin, 140 s on a normal network, no end
 * through a hung one; mimocode 0.1.15 the same, 78 s), so the probe judged the silent process stalled and the composer
 * said 「读取 OpenCode 的模型失败」 (GUYI-AI/gugu-dev#1822). Reading the model list does not need the plugins: the
 * built-in providers and the user's own provider config are what lists models, and with the same config and a warm
 * cache the list was identical with and without `--pure` (opencode 42 = 42, mimocode 16 = 16 model ids).
 *
 * `--pure` is the documented flag on both (`run without external plugins`, opencode 1.18.0 through 1.19.6, mimocode
 * 0.1.15). Only the probe takes it: a real session still loads and installs the user's plugins.
 */
const NO_EXTERNAL_PLUGINS = ['--pure'];

/**
 * The permission menu offers the modes this probe reports, and full access is an agent Gugu declares: without it here,
 * the menu greyed full access out (OpenCode, MiMo Code 0.1.18, Kilo Code 7.8.27). It goes into the project config of
 * the probe's own scratch directory, beside whatever config the user has.
 */
function opencodeFamilyCatalogProbe(scratchDir: string, configFile: string, args: string[]) {
  const content = JSON.stringify({ agent: { 'full-access': OPENCODE_FAMILY_FULL_ACCESS_AGENT } });
  return { args, files: [{ path: join(scratchDir, configFile), content }] };
}

export const mimocodeCatalogProbeOverlay = (scratchDir: string) => opencodeFamilyCatalogProbe(scratchDir, 'mimocode.json', NO_EXTERNAL_PLUGINS);
export const kilocodeCatalogProbeOverlay = (scratchDir: string) => opencodeFamilyCatalogProbe(scratchDir, 'kilo.json', []);

export function opencodeIs2x(harnessVersion: string | null | undefined): boolean {
  return harnessVersion ? Number.parseInt(harnessVersion, 10) >= 2 : false;
}

/**
 * OpenCode 2.x (`@opencode/cli`) has no `--pure`: `acp --pure` exits 1 with `Unrecognized flag: --pure` (2.0.0, 2.4.3,
 * gpu2 2026-12-01), and no equivalent flag or env was found. Its probe runs without it; a cold plugin install can then
 * hold the probe up again, as it did on 1.x before `--pure`.
 */
export function opencodeCatalogProbeOverlay(scratchDir: string, harnessVersion: string | null) {
  return opencodeFamilyCatalogProbe(scratchDir, 'opencode.json', opencodeIs2x(harnessVersion) ? [] : NO_EXTERNAL_PLUGINS);
}
