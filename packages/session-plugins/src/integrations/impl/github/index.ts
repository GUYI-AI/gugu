import { summary } from './summary';
import { toVerifyResult } from '../../capabilities/auth';
import { defineIntegrationPlugin, registerIntegrationPluginBehavior } from '../../plugin';
import { verifyGitHubCredentials } from './client';
import { icon } from './icon';

const plugin = defineIntegrationPlugin(
  {
    id: 'github',
    catalog: summary.catalog,
    name: summary.name['zh-CN'],
    description: summary.description,
    websiteUrl: 'https://github.com',
  },
  {
    auth: {
      methods: [
        {
          kind: 'oauth-device',
          clientId: 'Ov23ligC35uHWopzCeWf',
          scopes: ['repo', 'read:user', 'read:org'],
        },
      ],
    },
  },
  { icon }
);

export const provider = registerIntegrationPluginBehavior(plugin, {
  auth: {
    verify: async (_host, credentials) => toVerifyResult(await verifyGitHubCredentials(credentials)),
  },
});
