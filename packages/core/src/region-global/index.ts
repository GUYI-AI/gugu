import type { ModelRoute } from '../shared/modelRoute';

export const modelRoute: ModelRoute = {
  of: (choice) => (choice ? 'platform' : choice === null ? 'own' : 'agent-default'),
  launchSelection: (selection) => selection,
  requireCredential: () => {},
};

export { ownAccounts } from './ownAccounts';
