import {
  PLATFORM_PROVIDER_NAME,
  positiveWindow,
  trimmedValue,
  type PlatformModelLoad,
  type SessionModelCapability,
} from '@gugu/session-core/agents/plugins';
import { openCodeFamilyImageInput, openCodeFamilyProvider, openCodeFamilyReasoningEntry } from './opencode-family-model-config';

/** The id Gugu gives the provider block it injects into an opencode session. */
const OPENCODE_PLATFORM_PROVIDER_ID = 'gugu-platform'

// OpenCode validates custom model entries against its current models.dev shape. The
// served GLM-5.2 catalog entry is context=1,000,000 and output=131,072; keep the
// output limit in the provider block instead of letting session/new reject the config.
const OPENCODE_PLATFORM_OUTPUT_LIMIT = 131_072

/**
 * opencode 系(opencode 本体 + 它的 fork MiMo-Code)的整份配置文档注入。
 *
 * 文档经**一个环境变量**整体送进去,不落盘:它是 merge 到用户自己的配置之上而不是替换
 * (opencode 1.18.25 实测:用户 opencode.json 里声明的 provider 与注入的那个同时解析得到),
 * 所以能只为这一个进程钉住模型,而不动用户的 provider / agent / MCP。
 *
 * ⚠️ **两家必须共用这一份**。它们是同一份上游代码,配置形状逐字相同;各写一份的话,
 *    改了一边忘了另一边 = 那家收到一份它读不懂的文档,而 opencode 系对读不懂的配置是
 *    **静默走默认**,不是报错 —— 症状会表现成「界面选了咕咕的模型、请求却带着别的模型名」,
 *    然后被网关按白名单拒掉,离病根隔着两层。
 *
 * ❌ 非平台会话只钉模型、不写 provider:写了就会把用户自己配的端点顶掉。
 */
/** #5824 The SDK selects the request path. OpenCode 1.18.28 returned 503 for every platform
 * model when fixed to openai-compatible after the gateway switched routes on 2026-09-17.
 * Changing just npm switched the observed endpoint from Chat Completions to Responses. */
const OPENCODE_FAMILY_SDK_PACKAGE = {
  'openai-responses': '@ai-sdk/openai',
  'openai-chat-completions': '@ai-sdk/openai-compatible',
} as const

export function openCodeFamilyConfigContent(
  envKey: 'OPENCODE_CONFIG_CONTENT' | 'MIMOCODE_CONFIG_CONTENT' | 'KILO_CONFIG_CONTENT',
  protocol: keyof typeof OPENCODE_FAMILY_SDK_PACKAGE,
  model: SessionModelCapability,
  reasoning: Parameters<typeof openCodeFamilyReasoningEntry>[0],
): PlatformModelLoad {
  const selectedModel = trimmedValue(model.model)
  if (!selectedModel) return {}
  const platform = model.platformProvider
  if (!platform) {
    return { spawnEnv: { [envKey]: JSON.stringify({ model: selectedModel }) } }
  }
  const contextWindow = model.contextWindow
  // A limit requires its own context window. Omit the limit when the window is unknown.
  const modelEntry = (id: string, window: number | null | undefined) => openCodeFamilyModelEntry(model, reasoning, id, window)
  // Declare the full switchable model set with each entry's own context window.
  // Spawn config is the session's model list. With only one declared model, just one Gugu option appeared among 417; copying one context size across the set shifts the compaction point after a switch.
  const platformModels = model.platformModels?.length
    ? model.platformModels
    : [{ id: selectedModel, contextWindow }]
  const models: Record<string, unknown> = {}
  for (const { id: rawId, contextWindow: window } of platformModels) {
    const id = rawId.trim()
    if (id) models[id] = modelEntry(id, id === selectedModel ? contextWindow ?? window : window)
  }
  // 选中的那个必须在表里 —— 目录与令牌之间有任何时序差时,至少这一轮跑得动。
  if (!models[selectedModel]) models[selectedModel] = modelEntry(selectedModel, contextWindow)
  // 模型的寻址方式是 `provider/model`,所以平台模型只有在同一份文档里连 provider 一起声明
  // 之后才选得中。两半都是会话级的,随进程消亡。
  // 一把 API Key 连接:块叫连接的名字(这一家界面上显示的那一格),❌「Gugu 平台额度」;平台会话原样。
  const provider = openCodeFamilyProvider(model, { id: OPENCODE_PLATFORM_PROVIDER_ID, name: PLATFORM_PROVIDER_NAME })
  return {
    spawnEnv: {
      [envKey]: JSON.stringify({
        provider: {
          [provider.id]: {
            npm: OPENCODE_FAMILY_SDK_PACKAGE[protocol],
            name: provider.name,
            options: { baseURL: platform.baseUrl, apiKey: platform.apiKey },
            models,
          },
        },
        model: `${provider.id}/${selectedModel}`,
      }),
    },
  }
}

function openCodeFamilyModelEntry(
  model: SessionModelCapability,
  reasoning: Parameters<typeof openCodeFamilyReasoningEntry>[0],
  id: string,
  window: number | null | undefined,
) {
  const custom = model.customModels?.entries.find((entry) => entry.id === id)
  const context = id === model.model ? window ?? custom?.contextWindow : custom?.contextWindow ?? window
  const reasoningEntry = !model.customModels ? openCodeFamilyReasoningEntry(reasoning, model.reasoningEffort) : {};
  const catalog = custom?.effortCatalog;
  const variants = reasoning.reasoningVariants;
  const armed = model.reasoningEffort;
  if (catalog?.kind === 'found' && variants && armed && catalog.efforts.includes(armed) && Object.hasOwn(variants, armed)) {
    const supported = Object.fromEntries(catalog.efforts.filter(effort => effort !== 'default' && Object.hasOwn(variants, effort))
      .map(effort => [effort, variants[effort]]));
    Object.assign(reasoningEntry, openCodeFamilyReasoningEntry({ ...reasoning, reasoningVariants: supported }, armed));
  }
  return {
    ...(positiveWindow(context) ? { limit: { output: custom?.maxOutput ?? OPENCODE_PLATFORM_OUTPUT_LIMIT, context } } : {}),
    ...openCodeFamilyImageInput(model, id),
    // 自定义模型在「默认」档整个不声明 variants:opencode 的 ACP 腿会把第一个 variant(low)当成当前档送出去。
    ...reasoningEntry,
  }
}
