import type { OwnAccounts } from '../shared/ownAccounts';

// The person's own accounts count everywhere.
export const ownAccounts: OwnAccounts = {
  read: (read) => read(),
  apiVars: true,
  strip: () => [],
  assertAllowed: () => {},
  importGroups: (groups) => groups,
  settingsEnv: {},
};
