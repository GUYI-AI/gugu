import type { ModelRoute } from '../shared/modelRoute';

/** A conversation left on anything but a platform model starts on the harness's entry here. */
const DEFAULT_MODEL: Readonly<Record<string, string>> = { claude: 'deepseek-v4.1-flash', codex: 'glm-5.3-flash' };
const FALLBACK_MODEL = 'deepseek-v4.1-flash';

// The mainland China edition has no account of the person's own to run on: every route is the platform.
export const modelRoute: ModelRoute = {
  of: () => 'platform',
  launchSelection(selection, engineId, protocol) {
    if (selection.source === 'platform') return selection;
    // The mark is how a finished build is searched for this directory (scripts/region/region.mjs).
    if (!protocol) throw new Error(`[gugu-region-cn] ${engineId} is not available in this edition`);
    return { source: 'platform', modelId: DEFAULT_MODEL[engineId] ?? FALLBACK_MODEL, protocol };
  },
  requireCredential(env, fail) {
    if (!Object.keys(env).length) throw fail();
  },
};

export { ownAccounts } from './ownAccounts';
