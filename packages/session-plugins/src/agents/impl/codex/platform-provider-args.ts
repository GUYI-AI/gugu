import type { PlatformCallableRoutes } from '@gugu/session-core/agents/plugins';
import { platformStandaloneSearchGranted } from '@gugu/session-core/agents/plugins';
import { CODEX_WIRE_API } from './platform';

// Fresh gateway threads share one native provider. Existing custom threads can still
// resume under their stored provider key, with the same active endpoint and credentials.
export const CODEX_PLATFORM_PROVIDER_ID = 'gugu_platform';
export const CODEX_LEGACY_CONNECTION_PROVIDER_ID = 'gugu_connection';

export function withCodexLegacyConnectionProvider(args: string[]): string[] {
  const current = `model_providers.${CODEX_PLATFORM_PROVIDER_ID}.`;
  const legacy = `model_providers.${CODEX_LEGACY_CONNECTION_PROVIDER_ID}.`;
  return [...args, ...args.filter((arg) => arg.startsWith(current)).flatMap((arg) => ['-c', legacy + arg.slice(current.length)])];
}

/**
 * 「这条 codex 会话花的是咕咕额度」这件事在 argv 上的**唯一**写法。
 *
 * 此前同一串 `-c model_providers.*` 抄了三份(插件的 ACP 起法、会话包物化器、宿主给可见 TUI 的那份),
 * 加一格就得改三处、漏一处就是两个进程说两种话。现在三处都调这里。
 *
 * 除 provider 声明外还有一格 `features.apps=false`(#6264):codex 的 ChatGPT Apps 连接器
 * (`codex_apps` MCP)只认用户**自己的 ChatGPT 登录**(codex-rs `host_owned_codex_apps_enabled`:
 * `apps_enabled && auth.uses_codex_backend()`)。咕咕额度的会话从不用那份登录 —— 它过期时,每条会话
 * 开头都会在终端里甩一整段 `MCP client for codex_apps failed to start … 401 token_expired`,
 * 而它本就不该起。官方开关是 `features.apps`(learn.chatgpt.com/docs/config-file/config-reference,
 * 「Enable app (connector) integrations (stable; on by default)」),按次用 `-c` 关,❌ 不动用户的配置文件。
 * 自家账号的会话不经过这里,codex 自己的行为原样保留。
 *
 * 令牌不在这里:`env_key` 指名的是环境变量的**名字**,值走环境 —— argv 在进程表里人人可读。
 * 引号规则按值的性质分:显示名和 URL 是 TOML 字符串;env_key / wire_api 是裸标识符,不加引号
 * (与线上跑通验证过的那一串逐字节相同)。
 */
export const CODEX_PLATFORM_DISABLE_APPS_ARGS: readonly string[] = ['-c', 'features.apps=false'];

// HTTP retries emit no app-server notification. Use the visible stream retry loop instead.
// Codex defaults (4 HTTP retries nested in 5 stream retries) allow 30 attempts with ~24.2s
// of local backoff. Seven stream retries allow 8 attempts with ~25.4s of local backoff.
export const CODEX_PLATFORM_RETRY_CONFIG = { request_max_retries: 0, stream_max_retries: 7 } as const;

export function codexPlatformProviderConfigArgs(input: {
  providerId: string;
  providerName: string;
  baseUrl: string;
  /** 签发响应的 `callable_routes`;缺席 = 老服务端 = 不开联网搜索。 */
  callableRoutes?: PlatformCallableRoutes;
  /** 会话起步的模型(网关别名):它在搜索路由上,才留着联网搜索。 */
  model?: string;
}): string[] {
  const id = input.providerId;
  const args = [
    '-c', `model_provider=${id}`,
    '-c', `model_providers.${id}.name=${JSON.stringify(input.providerName)}`,
    '-c', `model_providers.${id}.base_url=${JSON.stringify(input.baseUrl)}`,
    '-c', `model_providers.${id}.env_key=OPENAI_API_KEY`,
    '-c', `model_providers.${id}.wire_api=${CODEX_WIRE_API}`,
    ...Object.entries(CODEX_PLATFORM_RETRY_CONFIG).flatMap(([key, value]) => ['-c', `model_providers.${id}.${key}=${value}`]),
    // Codex's own image tool stays off (it needs an OpenAI actor header and asks for a model name fixed in Codex): every
    // harness draws with gugu's generate_image, on whatever model the gateway grants on the image route.
    // The remote TUI must receive this same block: its thread configuration overrides the server's.
    ...(platformStandaloneSearchGranted(input.callableRoutes, input.model) ? [
      '-c', `model_providers.${id}.supports_standalone_web_search=true`,
      '-c', 'features.standalone_web_search=true',
      '-c', 'web_search="live"',
    ] : []),
    ...CODEX_PLATFORM_DISABLE_APPS_ARGS,
  ];
  return id === CODEX_PLATFORM_PROVIDER_ID ? withCodexLegacyConnectionProvider(args) : args;
}
