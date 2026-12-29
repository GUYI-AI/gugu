import { summary } from './summary';
import { toVerifyResult } from '../../capabilities/auth';
import { defineIntegrationPlugin, registerIntegrationPluginBehavior } from '../../plugin';
import { verifyPlainCredentials } from './client';
import { icon } from './icon';

const plugin = defineIntegrationPlugin(
  {
    id: 'plain',
    catalog: summary.catalog,
    name: summary.name['zh-CN'],
    description: summary.description,
    websiteUrl: 'https://www.plain.com',
  },
  {
    auth: {
      methods: [
        {
          kind: 'form',
          fields: [
            {
              id: 'apiKey',
              label: { en: 'API key', 'zh-CN': 'API 密钥' },
              secret: true,
              required: true,
              placeholder: { en: 'Plain API key', 'zh-CN': 'Plain API 密钥' },
            },
          ],
          help: { en: 'Create an API key from Plain settings.', 'zh-CN': '在 Plain 设置里新建一个 API 密钥。' },
        },
      ],
    },
  },
  { icon }
);

export const provider = registerIntegrationPluginBehavior(plugin, {
  auth: {
    verify: async (_host, credentials) => toVerifyResult(await verifyPlainCredentials(credentials)),
  },
});
