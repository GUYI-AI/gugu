import type { IPlatformModelBehavior } from './platform-model';
import type { McpServer } from '@agentclientprotocol/sdk';
import type {
  CapabilityPackage,
  DirectorySymlinkOverlay,
  GeneratedArtifact,
  GeneratedSymlink,
  JsonMerge,
  JsonOverlay,
  RetiredArtifact,
  TomlOverlay,
} from './session-bundle-artifacts';
import type { Degradation, HarnessSessionSurface } from './session-bundle-delivery';
import type { SessionTuiHostAdapter } from './session-bundle-sessionpage';
import type { ExtensionSkill } from './session-bundle-extension';
import type { ModelConfigDialect, SessionAutonomyCapability, SessionMcpServer, SessionModelCapability, SessionPromptBlocks } from './session-bundle-model';

export interface SessionCapabilityBundle {
  /** Stable product conversation/session key for adapters that need per-session owned state. */
  sessionKey?: string;
  mcpServers: readonly SessionMcpServer[];
  /**
   * 用户在 `/mcp` 里为这条会话**关掉**的那几台 server(harness 自己的配置键)。
   *
   * ⚠️ 它与上面的 `mcpServers` **不是一回事,别合并**:
   * `mcpServers` 是**咕咕自己注入**的那些(它们本来就不在用户配置里);
   * 这一格说的是**用户自己配置里的**那些里,哪几台这一次不要装载。
   * 两者载体不同 —— 前者经 `session/new` 递过去,后者只能在 spawn 配置里说
   * (各家方言见 spec `mcp-session-toggle`)。
   *
   * ⚠️ `[]` 与缺席**不同**:`[]` = 用户决定过、一台没关;缺席 = 从没碰过。
   * 各家物化器按 `mcpToggleDirective` 处理,一台都没关时它返回 `none`,不发任何指令。
   */
  mcpDisabled?: readonly string[];
  /** #6387 Skills installed extensions bring to this session. */
  extensionSkills?: readonly ExtensionSkill[];
  /**
   * Who the agent is and its groups' rules, read at this start (`sessionContextOf`), for a harness that has no
   * SessionStart hook to read it itself (`SESSION_CONTEXT_AT_OPEN`). Absent for every other harness: they run the hook.
   */
  sessionContext?: string;
  /**
   * #7199 The Browser Use App is installed, on and allowed to give agents tools on this machine: the session's browser is
   * its `browser_*` tools. Set by the host when the session opens; absent = no Gugu browser in this session.
   */
  browserUse?: true;
  /** The host disables harness-owned browser plugins even when its Browser Use App is unavailable. */
  disableNativeBrowser?: true;
  env: Readonly<Record<string, string | undefined>>;
  model: SessionModelCapability | null;
  autonomy: SessionAutonomyCapability | null;
  promptBlocks: SessionPromptBlocks;
  packages: readonly CapabilityPackage[];
}

/**
 * Materializers are synchronous pure functions: they turn one declaration into values, paths and
 * patches. Every filesystem read/write — including resolving the sources they name — belongs to
 * the apply layer, which is why the context carries no filesystem handle.
 */
export interface ISessionBundleBehavior {
  /** Exact host implementation for transport-owned session-TUI lifecycles; absent means direct materialization. */
  sessionTuiHostAdapter?: Exclude<SessionTuiHostAdapter, 'provider-session-bundle'>;
  /** 平台模型的写法(见 `IPlatformModelBehavior`)。`platform` 声明为 supported 的家必须有,注册时核。 */
  platformModel?: IPlatformModelBehavior;
  /**
   * Set by a harness whose command line takes neither: a terminal start's permission mode and own-account model then
   * reach `materialize`, which writes them into the session's config in this dialect.
   */
  tuiConfigDialect?: ModelConfigDialect;
  /** Set by a harness whose chat config depends on the installed version: a chat start then passes `harnessVersion`. */
  acpConfigByVersion?: true;
  materialize(
    ctx: {
      surface: HarnessSessionSurface;
      lifecycle: 'fresh' | 'fork' | 'resume';
      cwd: string;
      /**
       * 这一次 spawn 的 argv **会不会自己带续跑 flag**。
       *
       * ⚠️ 与 `lifecycle` **不是**一回事，别拿 `lifecycle === 'resume'` 代替它。
       * `lifecycle` 由 `resumeProviderSessionId` 推出，而 argv 的续跑分支看的是
       * `isResuming`（`buildStandardCommand`）。两者在**「要续跑、但引擎自己的 session id
       * 还没拿到」**那一格上分叉：`resolveAgentSessionCommandArgs` 只对
       * 声明了 `sessions.resumeNeedsProviderId` 的家把 `isResuming` 压成 false，
       * 没声明的家原样透传 ⇒ `lifecycle === 'fresh'` 而 argv 里已经有 `-C` 了。
       *
       * 谁需要它：往 argv 上追加**与续跑 flag 互斥**的参数的家。套错会「平时零发作、
       * 只在极端路径显形」——那一发不是降级，是**引擎拒绝启动**。
       */
      isResuming?: boolean;
      /**
       * 这次起进程要打开的引擎原生会话(续接的那条,或分叉的来源);新开一条时缺席。
       * 谁需要它:按会话存档分两个程序、两个程序收 MCP 的通道又不同的家(Antigravity 聊天面板腿)。
       */
      providerSessionId?: string;
      /** The installed version a chat start runs; set only for a harness with `acpConfigByVersion`. */
      harnessVersion?: string | null;
    },
    bundle: SessionCapabilityBundle
  ): SessionMaterialization;
}

export type SessionMaterializationContext = Parameters<ISessionBundleBehavior['materialize']>[0];

export type CapabilityUnit = 'mcp' | 'env' | 'model' | 'autonomy' | 'promptBlocks' | 'packages';

export interface SessionMaterialization {
  argsAppend: readonly string[];
  env: Readonly<Record<string, string>>;
  /**
   * 咕咕投递的工具不随开会话请求一起到,要等引擎自己来连、来列:本会话里由咕咕托管的每一台送出 `tools/list` 应答
   * 之前宿主 ❌ 发首句(`hostedMcpToolsListedGate`)。缺席 = 不用等。
   */
  promptAwaitsGuguTools?: true;
  /** Native per-thread config overrides for app-server style session-open calls. */
  threadConfig?: Readonly<Record<string, unknown>>;
  /** Native fields for the provider's thread/start call, kept out of process argv. */
  threadStart?: Readonly<Record<string, unknown>>;
  /**
   * #6387 Skill folders the engine registers at runtime as extra skill roots (activation `'skill-roots'`):
   * each holds `<skill>/SKILL.md` entries, made by this materialization's `symlinks`.
   */
  skillRoots?: readonly string[];
  /** Provider-native fields for an HTTP/session create request (for example OpenCode's agent mode). */
  sessionCreatePatch?: Readonly<{ agent?: string }>;
  acp?: { mcpServers: readonly McpServer[]; meta?: Record<string, unknown> };
  prompt?: {
    value: string;
    delivered: readonly (keyof SessionPromptBlocks)[];
    /**
     * 这段话走哪根管子进 agent —— behavior `agent-context-injection` 的 ② 与 ③。
     *
     * - `'system'`(缺省)= ②:走**系统位**。宿主落成 `session/new` 的
     *   `_meta.systemPrompt.append`,再由各家适配层映射到自己的系统位
     *   (codex 的 `developerInstructions`、claude 的 `systemPrompt.append`)。
     * - `'session-context'` = ③:没有系统位可坐,以**用户级载体**进到首轮的输入里。
     *
     * ⚠️ **必须显式区分,❌ 不许合成一个字段。** 两者的判据正相反:② 要求这段话
     * **不得**出现在任何一次发往 provider 的 prompt 里(`@@@system-prompt-channel`),
     * ③ 要求它**必须**在首轮的 prompt 里。合成一个 ⇒ 两边的判据互相把对方变成平凡真。
     *
     * ⚠️ 缺省是 `'system'`:既有的家一个字都不用改,而新写的家要走 ③ 必须**显式写出来** ——
     * 让「我走的是用户级载体」成为一句说出口的话,而不是一个默认值。
     */
    carrier?: 'system' | 'session-context';
  };
  configMerges: readonly JsonMerge[];
  artifacts: readonly GeneratedArtifact[];
  /**
   * Gugu-owned workspace/home artifacts the host must retire before spawn, matched **byte-exact**:
   * the apply layer deletes a file only when its bytes deep-equal `content`, and leaves anything
   * else (a genuinely user-owned file at the same path) untouched. Used by #4895 to reclaim the
   * OpenCode notification plugin residue from workspaces polluted by the old implementation without
   * ever deleting a user's own file.
   */
  retiredArtifacts?: readonly RetiredArtifact[];
  tomlOverlays?: readonly TomlOverlay[];
  jsonOverlays?: readonly JsonOverlay[];
  symlinks?: readonly GeneratedSymlink[];
  directorySymlinkOverlays?: readonly DirectorySymlinkOverlay[];
  report: {
    adapterId: string;
    surface: HarnessSessionSurface;
    units: Record<
      CapabilityUnit,
      { status: 'loaded' } | { status: 'degraded'; reason: Degradation }
    >;
    discoveredCommands: readonly string[];
  };
}
