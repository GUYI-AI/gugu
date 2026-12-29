import { summary } from './summary';
import { toVerifyResult } from '../../capabilities/auth';
import { defineIntegrationPlugin, registerIntegrationPluginBehavior } from '../../plugin';
import { verifyGitLabCredentials } from './client';
import { icon } from './icon';

const plugin = defineIntegrationPlugin(
  {
    id: 'gitlab',
    catalog: summary.catalog,
    name: summary.name['zh-CN'],
    description: summary.description,
    websiteUrl: 'https://gitlab.com',
  },
  {
    auth: {
      methods: [
        {
          kind: 'form',
          fields: [
            {
              id: 'instanceUrl',
              label: { en: 'Instance URL', 'zh-CN': '实例地址' },
              required: true,
              placeholder: { en: 'https://gitlab.com', 'zh-CN': 'https://gitlab.com' },
              defaultValue: 'https://gitlab.com',
            },
            {
              id: 'apiToken',
              label: { en: 'Personal access token', 'zh-CN': '个人访问令牌' },
              secret: true,
              required: true,
              placeholder: { en: 'Personal access token', 'zh-CN': '个人访问令牌' },
            },
          ],
          help: { en: 'Create a personal access token with read_api scope in GitLab settings.', 'zh-CN': '在 GitLab 设置里新建一个带 read_api 权限的个人访问令牌。' },
        },
      ],
    },
  },
  { icon }
);

export const provider = registerIntegrationPluginBehavior(plugin, {
  auth: {
    verify: async (_host, credentials) => toVerifyResult(await verifyGitLabCredentials(credentials)),
  },
});
