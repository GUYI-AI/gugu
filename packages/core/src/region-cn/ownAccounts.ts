import type { OwnAccounts } from '../shared/ownAccounts';

/** Besides the connection variables: what names a model or adds to a request. */
const MODEL_ENV = ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'CLAUDE_CODE_SUBAGENT_MODEL', 'ANTHROPIC_CUSTOM_HEADERS'];

/**
 * Any of these switches, set by a project's settings file, would move Claude Code to a cloud provider's own endpoint
 * and models; pinned empty in the higher-precedence document, they stay off.
 */
const CLOUD_PROVIDERS = ['BEDROCK', 'VERTEX', 'FOUNDRY', 'MANTLE', 'ANTHROPIC_AWS', 'ANTHROPIC_GOOGLE_CLOUD', 'GATEWAY'];

// The mainland China edition runs on Gugu models only: nothing of the person's own comes in.
export const ownAccounts: OwnAccounts = {
  read: async (_read, none) => none,
  apiVars: false,
  // The login shell's own variables come through whole, so the account ones are taken out by name.
  strip(env, connectionNames) {
    const names = [...new Set([...connectionNames, ...MODEL_ENV])];
    for (const name of names) delete env[name];
    return names;
  },
  assertAllowed() {
    // The mark is how a finished build is searched for this directory (scripts/region/region.mjs).
    throw new Error('[gugu-region-cn] This edition runs on Gugu models only');
  },
  // The person's settings name their own models, keys and endpoints; the rest is still copied in.
  importGroups: (groups) => groups.filter((group) => group.id !== 'settings'),
  settingsEnv: Object.fromEntries(CLOUD_PROVIDERS.map((provider) => [`CLAUDE_CODE_USE_${provider}`, ''])),
};
