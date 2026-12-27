import type { McpServerOwner } from '../../../mcp/session-toggle';
import type { GuguPermissionMode } from '../../../acp/models/permissions';
import type { CustomModelEntry, PiCustomModelProvider } from '../../../models/custom-model';

/**
 * Where a platform session's harness sends its model requests and how it authenticates there.
 * `credential-proxy`: `baseUrl` is the host's loopback relay and `apiKey` the host secret.
 * `credential-helper`: `baseUrl` is the gateway, `apiKey` is empty and `apiKeyCommand` prints a fresh ticket
 * (`{"access_token","expires_in"}`) — the harness runs it before a request once the previous one is due.
 */
export type PlatformProvider = { baseUrl: string; apiKey: string; apiKeyCommand?: string };

export type SessionMcpServer =
  | {
      name: string;
      /** Omitted on legacy HTTP declarations; stdio is always explicitly discriminated. */
      transport?: 'http';
      url: string;
      /** Environment variable name only; the credential value stays in the child-process env. */
      authorizationEnv?: string;
      alwaysLoad?: boolean;
      owner?: McpServerOwner;
      /** 资源库 → MCP 勾上的那台(用户自己的 server,经咕咕送):Claude 把它放进单独一个插件,❌ 混进咕咕品牌的那个。 */
      library?: true;
    }
  | {
      name: string;
      transport: 'stdio';
      command: string;
      args?: readonly string[];
      /** Map of MCP env names to references in the child-process environment, never raw values. */
      env?: Readonly<Record<string, string>>;
      cwd?: string;
      alwaysLoad?: boolean;
      owner?: McpServerOwner;
      /** 资源库 → MCP 勾上的那台(用户自己的 server,经咕咕送):Claude 把它放进单独一个插件,❌ 混进咕咕品牌的那个。 */
      library?: true;
    };

export const MODEL_CONFIG_DIALECTS = [
  'codex-config-flags',
  'provider-env',
  'pi-models-json',
  'opencode-config-content',
  'qwen-openai-env',
  'hermes-serve-env',
  'grok-xai-env',
  'gemini-env',
  'kimi-model-env',
  'qoder-byok-settings',
  'mimocode-config-content',
  'kilocode-config-content',
  'copilot-provider-env',
  'zcode-provider-table',
  'codebuddy-settings-env',
  'dsh-patch-document',
] as const;

export type ModelConfigDialect = (typeof MODEL_CONFIG_DIALECTS)[number];

export const MODEL_CONFIG_DIALECT = { requiresContextWindow: new Set<ModelConfigDialect>(['opencode-config-content', 'mimocode-config-content', 'kilocode-config-content']) };

/**
 * 签发响应的 `callable_routes`(#6921):网关路由原文(`/v1/images/generations`)→ 这枚会话令牌在那条路由上能调的模型。
 * 只给 harness 判断要不要打开对应的内置工具(codex 联网搜索),❌ 不进模型选择器。
 */
export type PlatformCallableRoutes = Readonly<Record<string, readonly string[]>>;

export interface SessionModelCapability {
  dialect: ModelConfigDialect
  model?: string
  /** Selected custom record, plus the stable provider catalog for Pi's shared configuration. */
  customModels?: {
    connectionId: string;
    routeId?: string;
    entries: readonly CustomModelEntry[];
    piProviders?: readonly PiCustomModelProvider[];
  }
  reasoningEffort?: string
  serviceTier?: string
  /** Per-session Fast intent, independently gated by the current native model. */
  fastMode?: boolean
  /**
   * The platform relay this session was issued, when it is running on Gugu quota.
   *
   * Only set for platform sessions. Harnesses that cannot be redirected by a bare
   * base-URL/key pair (opencode reads a config document, not provider env vars) need
   * the endpoint and the session token together with the model id, because for them
   * "which model" and "whose endpoint" are one declaration rather than two.
   *
   * Deliberately passed in rather than read back out of the spawn environment: on a
   * BYOK or default session that environment may legitimately carry the user's own
   * OPENAI_API_KEY, and treating that as a platform token would bill the wrong party
   * and leak a user key into a Gugu-authored provider block.
   */
  platformProvider?: PlatformProvider
  /**
   * Who provides the model, in the name the harness's own UI shows for the provider block Gugu writes.
   *
   * Set only for an API key connection (#2507): the connection's name — the user's note, or the generated
   * one ("Pi 1"). The endpoint and key there are the user's, so the harness must not call that provider
   * "Gugu 平台额度" / `gugu-platform`. Absent = a Gugu-model session: each writer keeps its platform id and
   * name byte-for-byte. Each writer decides where the name goes (pi shows the provider id, opencode its name).
   */
  providerName?: string
  /**
   * The interface the provider block speaks, when it is not the harness's declared platform `wireProtocol`.
   *
   * Custom records select among the writer's declared OpenAI protocols. Absent uses the harness's native platform protocol.
   */
  wireProtocol?: 'openai-responses' | 'openai-chat-completions'
  /**
   * Every Gugu model this session may run on, for harnesses whose own model picker we
   * populate.
   *
   * A platform session points the whole process at Gugu's relay, so any model the harness
   * offers that we do not serve would be rejected on use. Listing ours — and only ours — in
   * the picker is what keeps the harness's own switcher from becoming a trap. It is a set,
   * not one id, because the user is entitled to switch among them; `model` remains the one
   * the session starts on.
   */
  platformModels?: readonly {
    id: string
    displayName: string
    contextWindow?: number | null
    reasoningEfforts?: readonly string[] | null
    /**
     * Takes image input: a platform model's model spec `input_image`, always present for platform models.
     * Absent only for models of the user's own connections, which have no model spec: nothing is declared.
     */
    inputImage?: boolean
  }[]
  /**
   * The reasoning levels this platform model accepts (`billing.platform_models.reasoning_efforts`, #6447).
   *
   * Per model, like the window: the gateway passes `reasoning.effort` / `output_config` through and each
   * upstream validates its own set (glm-5.3 low/high/max, claude-opus-5 up to max). Codex's catalog
   * declares it for models codex has no metadata for. Null/absent = the directory has none.
   */
  reasoningEfforts?: readonly string[] | null
  /**
   * The platform model's real context window, in tokens (`billing.platform_models.context_window`).
   *
   * A harness sizes its own compaction against whatever window it believes the model has, and a
   * gateway alias is never an id it recognizes — so left alone every one of them falls back to a
   * conservative default and compacts (or hard-errors) far below the real limit. Gugu owns the
   * true value, so Gugu states it.
   *
   * Carried on the capability rather than folded into `platformSettingsEnv` because only Claude
   * Code takes it as an environment variable; codex takes a config flag and opencode a field
   * inside its config document. Each harness emits it in its own shape (see each plugin's `platform-model.ts`).
   *
   * Null/absent = unknown. Dialects that can keep their own conservative default may omit it;
   * OpenCode-family config documents omit the whole `limit` block when the window is unknown (generic
   * materialization, an API key connection — their schema requires `limit.context` once `limit` is
   * present), while the platform launch path rejects an unknown window before spawning.
   * ❌ Never substitute a guess: too large turns "compacts early" into "overflows the gateway",
   * which is the worse failure.
   */
  contextWindow?: number | null
  /**
   * The provider environment this platform session must run on, in the shape the harness's own
   * **settings file** takes — for harnesses whose settings file out-ranks the process environment.
   *
   * Claude Code is one: an `env` block in `~/.claude/settings.json` is written into the process
   * environment at startup and therefore beats anything we exported before spawning (documented
   * on code.claude.com's env-vars page; caught on a real machine, where a user's own
   * `ANTHROPIC_BASE_URL` silently took a platform-billed session to their own gateway). Carrying
   * the values here lets the loader put them somewhere that outranks that file.
   *
   * Anthropic-shaped on purpose: `platformProvider.baseUrl` carries the `/v1` suffix the two
   * OpenAI-surface dialects need, which is exactly wrong for `ANTHROPIC_BASE_URL`.
   */
  platformSettingsEnv?: Readonly<Record<string, string>>
  /**
   * The issue response's `callable_routes` (#6921): gateway route, verbatim → the models this session
   * token may call there. Gates tool availability (Codex image generation/standalone search and
   * host-provided search); never a picker input. Absent = none (not a platform session, or the ticket grants none).
   */
  platformCallableRoutes?: PlatformCallableRoutes
  /**
   * The model that reviews Auto mode on this platform session: a Gugu model on the same ticket, or a host alias the
   * relay diverts to the user's own connection. The loader names it as the reviewer AND lists it as an allowed
   * model — Claude Code silently swaps a reviewer the session's model policy excludes (2.1.309, measured).
   * `null` = the host resolved no reviewer: the loader removes Auto mode from the session (`permissions.disableAutoMode`),
   * so the CLI's own mode switch cannot start it with a swapped-in reviewer either.
   */
  autoReviewModel?: string | null
}

export interface SessionAutonomyCapability {
  /** The exact product tier: the one channel every materializer reads (full access = `full-access`). */
  permissionMode: GuguPermissionMode;
}

export interface SessionPromptBlocks {
  platform?: string;
  identity?: string;
}
