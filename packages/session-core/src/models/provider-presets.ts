import { normalizeModelBaseUrl, type ModelProtocol } from './custom-model';

export interface ProviderPreset {
  id: string;
  name: string;
  icon: string;
  group: 'coding-plan' | 'api';
  /** A coding plan's vendor, as its model tag and its Settings group say it (智谱 / Kimi / 火山方舟 / Z.ai). */
  vendor?: string;
  endpoints: ProviderPresetEndpoint[];
  docsUrl: string;
  sources: string[];
  checkedAt: string;
  modelsListing: boolean;
}

type ProviderPresetEndpoint = { protocol: ModelProtocol; baseUrl: string; source: string; supportsToolSearch?: true };

function preset(
  id: string, name: string, icon: string, group: ProviderPreset['group'],
  docsUrl: string, endpoints: [protocol: ModelProtocol, baseUrl: string, source?: string, supportsToolSearch?: true][], vendor?: string,
): ProviderPreset {
  const sourced = endpoints.map(([protocol, baseUrl, source = docsUrl, supportsToolSearch]) => ({
    protocol, baseUrl, source, ...(supportsToolSearch ? { supportsToolSearch } : {}),
  }));
  return {
    id, name, icon, group, docsUrl, endpoints: sourced, ...(vendor ? { vendor } : {}),
    sources: [...new Set(sourced.map(({ source }) => source))],
    checkedAt: '2026-11-18',
    modelsListing: sourced.some(({ protocol }) => protocol.startsWith('openai-')),
  };
}

/** Officially documented endpoints only; model names are read from the provider. */
export const providerPresets: readonly ProviderPreset[] = [
  preset('zhipu-coding', '智谱 GLM Coding Plan', 'zhipu', 'coding-plan',
    'https://docs.bigmodel.cn/cn/coding-plan/quick-start', [
      ['anthropic-messages', 'https://open.bigmodel.cn/api/anthropic'],
      ['openai-chat-completions', 'https://open.bigmodel.cn/api/coding/paas/v4'],
      ['openai-responses', 'https://open.bigmodel.cn/api/v1'],
    ], '智谱'),
  preset('kimi-coding', 'Kimi Code', 'kimi', 'coding-plan',
    'https://www.kimi.com/coding/docs/', [
      ['anthropic-messages', 'https://api.kimi.com/coding/'],
      ['openai-chat-completions', 'https://api.kimi.com/coding/v1'],
      ['openai-responses', 'https://api.kimi.com/coding/v1'],
    ], 'Kimi'),
  preset('ark-coding', '火山方舟 Coding Plan', 'volcengine', 'coding-plan',
    'https://www.volcengine.com/docs/82379/1928262', [
      ['anthropic-messages', 'https://ark.cn-beijing.volces.com/api/coding'],
      ['openai-chat-completions', 'https://ark.cn-beijing.volces.com/api/coding/v3'],
      ['openai-responses', 'https://ark.cn-beijing.volces.com/api/coding/v3', 'https://docs.volcengine.com/docs/ark/coding-plan-personal-ai-codex'],
    ], '火山方舟'),
  preset('zai-coding', 'Z.ai Coding Plan', 'zai', 'coding-plan',
    'https://docs.z.ai/devpack/quick-start', [
      ['anthropic-messages', 'https://api.z.ai/api/anthropic'],
      ['openai-chat-completions', 'https://api.z.ai/api/coding/paas/v4'],
    ], 'Z.ai'),
  preset('zhipu', '智谱开放平台', 'zhipu', 'api',
    'https://docs.bigmodel.cn/cn/guide/develop/openai/introduction', [
      ['anthropic-messages', 'https://open.bigmodel.cn/api/anthropic', 'https://docs.bigmodel.cn/cn/guide/develop/claude/introduction'],
      ['openai-chat-completions', 'https://open.bigmodel.cn/api/paas/v4'],
      ['openai-responses', 'https://open.bigmodel.cn/api/v1', 'https://docs.bigmodel.cn/cn/guide/develop/responses/introduction'],
    ]),
  preset('moonshot', 'Kimi 开放平台', 'kimi', 'api',
    'https://platform.kimi.com/docs/api/responses.md', [
      ['anthropic-messages', 'https://api.moonshot.cn/anthropic', 'https://platform.kimi.com/docs/api/messages.md'],
      ['openai-chat-completions', 'https://api.moonshot.cn/v1', 'https://platform.kimi.com/docs/guide/codex-kimi.md'],
      ['openai-responses', 'https://api.moonshot.cn/v1'],
    ]),
  preset('deepseek', 'DeepSeek', 'deepseek', 'api',
    'https://api-docs.deepseek.com/', [
      ['anthropic-messages', 'https://api.deepseek.com/anthropic', 'https://api-docs.deepseek.com/guides/anthropic_api'],
      ['openai-chat-completions', 'https://api.deepseek.com'],
    ]),
  preset('minimax', 'MiniMax', 'minimax', 'api',
    'https://platform.minimaxi.com/docs/guides/text-generation', [
      ['anthropic-messages', 'https://api.minimax.cn/anthropic', 'https://platform.minimaxi.com/docs/api-reference/text-anthropic-api'],
      ['openai-chat-completions', 'https://api.minimax.cn/v1'],
    ]),
  preset('openai', 'OpenAI', 'openai', 'api',
    'https://developers.openai.com/api/docs/quickstart', [
      ['openai-chat-completions', 'https://api.openai.com/v1'],
      ['openai-responses', 'https://api.openai.com/v1'],
    ]),
  preset('anthropic', 'Anthropic', 'claude', 'api',
    'https://platform.claude.com/docs/en/api/overview', [
      ['anthropic-messages', 'https://api.anthropic.com', 'https://code.claude.com/docs/en/mcp#tool-search-through-an-llm-gateway', true],
    ]),
  preset('gemini', 'Google Gemini', 'gemini', 'api',
    'https://ai.google.dev/gemini-api/docs/openai', [
      ['openai-chat-completions', 'https://generativelanguage.googleapis.com/v1beta/openai'],
      ['gemini-generate-content', 'https://generativelanguage.googleapis.com/v1beta', 'https://ai.google.dev/gemini-api/docs/text-generation'],
    ]),
  preset('siliconflow', '硅基流动', 'siliconcloud', 'api',
    'https://docs.siliconflow.cn/cn/api-reference/chat-completions/chat-completions', [
      ['openai-chat-completions', 'https://api.siliconflow.cn/v1'],
    ]),
];

/** The protocols the providers' docs give for exactly this address; none for an address no preset names. */
export function officialEndpointsAt(address: string): { protocol: ModelProtocol; baseUrl: string }[] {
  const baseUrl = normalizeModelBaseUrl(address);
  const protocols = providerPresets.flatMap(({ endpoints }) => endpoints)
    .filter((endpoint) => normalizeModelBaseUrl(endpoint.baseUrl) === baseUrl).map(({ protocol }) => protocol);
  return [...new Set(protocols)].map((protocol) => ({ protocol, baseUrl }));
}

/**
 * The harnesses whose own sign-in is a coding plan: the vendor the plan is sold by (the Settings group and the model
 * tag), and the API preset whose domain tags the same harness when it runs on a pay-as-you-go key instead.
 */
export const subscriptionPlans: Readonly<Record<string, { vendor: string; apiPreset: string }>> = {
  codex: { vendor: 'ChatGPT', apiPreset: 'openai' },
  claude: { vendor: 'Claude', apiPreset: 'anthropic' },
};
