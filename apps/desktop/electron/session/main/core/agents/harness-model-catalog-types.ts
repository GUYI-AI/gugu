import type { CodexStartupKind } from '@gugu/core/local/codex-startup-failure.mjs';
import type { CodexPreparation } from '@gugu/core/local/codex-initialize.mjs';
import type { AgentAuthStatus } from '@gugu/session-core/agents/plugins';
import type { AcpPlatformInjection, SessionCommandDefinition } from '@gugu/session-core/acp';

/** 一条模型选项。字段就是协议给的那三个 —— 协议没有的，这里也不编。 */
export interface HarnessModelChoice {
  id: string;
  name: string;
  description?: string;
}

/**
 * 协议自报的一条**登录方式**。
 *
 * ⚠️ 它和 `HarnessModelChoice` 是两种东西,❌ 别再共用后者。共用正是 `type`/`args`/`env`
 *    三格被丢掉的原因:那个形状里根本没有位置放它们,于是「厂商在线上告诉我们该怎么登」
 *    被裁成了一个名字,而咕咕转头去手抄一张平行的登录命令表。
 *
 * 出处是 ACP v1 schema 本体(咕咕依赖的 `@agentclientprotocol/sdk` 自带,
 * `dist/schema/types.gen.d.ts` 的 `AuthMethod`):
 *   `AuthMethod = (AuthMethodEnvVar & {type:"env_var"}) | (AuthMethodTerminal & {type:"terminal"}) | AuthMethodAgent`
 *   并注明「When no `type` is present, the method is treated as `agent`」。
 */
type TerminalAuthLaunch =
  /**
   * 规范的 `type: "terminal"`:用**同一个 agent 程序和基础配置**再起一个交互进程,
   * 把 `args` **追加**在它原有参数之后、把 `env` 覆盖上去(规范原文:「Launch … with same
   * Agent program and base configuration」「Append the method's `args` and apply `env`」)。
   *
   * ⚠️ 「同一个 agent 程序」对 claude/codex **不是那个 CLI**,而是咕咕跑的那个 ACP adapter ——
   *    实测 claude 给的 `args` 是 `['--cli','auth','login','--claudeai']`,`--cli` 这个旗标
   *    只有 adapter 认。拿它去拼 `claude --cli auth login` 是一条不存在的命令。
   */
  | { style: 'append'; args: string[]; env?: Record<string, string> }
  /**
   * copilot 的 `_meta['terminal-auth']` 方言:给的是一条**完整命令行**(`command` + `args`),
   * 不是要追加的参数。实测 @github/copilot 1.0.80 里它由
   * `process.argv[0]` 与 `[...(argv[1] 若像脚本), 'login']` 现算出来。
   *
   * ⚠️⚠️ **接线之前先读这段**:这条 `command` 是厂商自己填的,**不保证是这家自己的程序**。
   *
   * 实测反例(2026-08-27,真起进程,`/tmp/acpprobe/o-mimo-meta1.json` 原始回包):
   * `@mimo-ai/cli` 0.1.13 是 opencode 的逐字节 fork,它自报
   *   `id:"opencode-login"`, `name:"Login with opencode"`,
   *   `_meta['terminal-auth']:{command:"opencode",args:["auth","login"]}`,
   *   连 `agentInfo.name` 都写着 `"OpenCode"`。
   * 而咕咕给 mimocode 起的 CLI 叫 `mimo`(见 `impl/mimocode/index.ts`)—— 也就是说
   * **照它说的做,是把用户支使去登另一家产品的账号**;装了 opencode 的用户会登错账号,
   * 没装的会拿到一句 command not found。(它自己的 `authenticate` 还无条件抛异常。)
   *
   * 对照组(同一批实测,证明这不是普遍现象、不能一刀切拒绝):
   *   · opencode 1.18.23 → `command:"opencode"` = 它**自己**的二进制,合法;
   *   · claude-code-acp 0.16.2 → `command:"node"` + 自家 `claude-agent-sdk/cli.js`,合法。
   *
   * ⇒ 真去起这个终端的那一刀,**必须**先判「这个程序是不是这家自己的」,判不出就只显示、
   *   不给动作。❌ 别把这一层的 `style:'command'` 当成「可以直接执行」的许可 —— 它只是
   *   「厂商这么说的」的忠实转录。护栏没写在这里,是因为本模块刻意只依赖 node 内置
   *   (插件登记表在另一棵依赖树上),而**真正该拦的位置是启动器**,那一刀还没做。
   */
  | { style: 'command'; command: string; args: string[] };

export interface HarnessAuthMethod {
  id: string;
  name: string;
  description?: string;
  /**
   * 判别符。三种各要**完全不同**的下一步动作,❌ 不能合并:
   *  · `agent`   —— agent 自己走完登录,客户端调协议的 `authenticate({methodId})`,不 spawn 任何东西;
   *  · `terminal`—— 客户端用**同一个 agent 程序**再起一个交互进程,append 它给的 `args`、apply `env`,
   *                 退出码 0 即成功。规范明写「Clients MUST NOT send an `authenticate` request
   *                 for a terminal method」;
   *  · `env_var` —— 客户端收集凭据、以环境变量交给 agent(schema 里仍标 UNSTABLE/@experimental)。
   *
   * `unknown` 是协议给了一个我们不认识的 `type`(规范允许自定义类型)。这时**只显示、不动作** ——
   * ❌ 不默认当成 `agent`:那会对着一个我们没读懂的方法发一个协议禁止的请求。
   */
  kind: 'agent' | 'terminal' | 'env_var' | 'unknown';
  /**
   * `terminal` 专属:这次登录**怎么跑**。两种形状语义不同,❌ 不许合并成一个 `args` 数组 ——
   * 一个是追加、一个是整条替换,混了就会拼出一条谁也没说过的命令。
   */
  terminal?: TerminalAuthLaunch;
  /** `env_var` 专属:要向用户收集、再作为环境变量交回去的那些变量。 */
  vars?: { name: string; label?: string; secret?: boolean; optional?: boolean }[];
  /** `env_var` 专属:去哪儿拿这份凭据。 */
  link?: string;
}

/**
 * 一家 harness 的模型目录状态。
 *
 * 四种状态各自对应一种界面表现，❌ 不要合并成「有/没有」：用户需要知道的是「该去装」
 * 还是「该去登录」还是「坏了」，这三件事的下一步动作完全不同。
 */
export type SubscriptionModelGroup = {
  connectionId: string;
  name: string;
  current: boolean;
  plan?: string;
  models: HarnessModelChoice[];
  /** The sign-in is kept in this Codex credential store (`keyring` / `auto`), which Gugu cannot read: no models, and the menu says why. */
  signInStore?: string;
};

export type HarnessCatalogState = (
  /** 还没探过。界面显示加载中，不是「没有模型」。 */
  | { kind: 'unknown' }
  /**
   * 探到了。`selected` 是 harness 自己当前选中的那个。
   *
   * `efforts` 来自同一份 `configOptions` 里 `category="thought_level"` 那一项（claude 的
   * `effort`、codex 的 `reasoning_effort`）。⚠️ 它是探针会话**当前模型**(`selected`)的档位:harness 换模型
   * 会按新模型重报(agy 1.5.25:Carbon 整项不报),所以只对 `selected` 成立 —— ❌ 当成每个模型都有的那一份。
   * 别的模型的档位读它自己的目录(`targetModelCatalog`)。
   *
   * 带上它是因为不带就是退化：插件静态表里每个模型都写了 `effortIds`，composer 据此决定要不要
   * 显示强度控件。换源时把它丢掉，等于顺手把强度选择从界面上抹了。
   */
  | {
    kind: 'ready';
    models: HarnessModelChoice[];
    selected: string | null;
    /** Routed selection whose provider and model this snapshot verified. */
    targetModel?: string;
    efforts: HarnessModelChoice[];
    selectedEffort: string | null;
    /** Native Fast option for this snapshot's selected model only. */
    permissionModes?: { id: string; name: string; description?: string }[];
    autoReview?: boolean;
    reviewerAvailable?: boolean;
    cliVersion?: string;
    fastMode?: { configId: string; selected: string | null; available: HarnessModelChoice[] };
    /**
     * 这份目录照一把 API Key 连接读(#2507)时:连接勾选的每个模型在这家目录里的 id(这家自己的写法,起步模型在前)。
     * 它们在 `models` 里的名字已经是裸模型名;活会话报的清单里同一个 id 就是同一条,输入框与 chip 照这里叫它。
     * 不是连接的目录 = 缺席。
     */
    connectionModels?: string[];
    /**
     * The slash commands this harness advertised to the probe's session (`availableCommands` on `session/new`, or its
     * latest `available_commands_update`). Before an agent has a session of its own this is the only list of its
     * commands: the new-agent composer and a session whose engine has not started yet offer these. Absent = none heard.
     */
    commands?: SessionCommandDefinition[];
  }
  /** harness 没装（起不来）。界面引导安装。 */
  | { kind: 'not-installed' }
  /**
   * 这个 agent 压根不说 ACP —— 没有活目录这回事，不是「没装」。
   *
   * 36 个插件里 15 个如此；其中 amp(4 条)还声明了 selectable 模型表
   * (antigravity 的 8 条静态表已随 #6335 撤掉:它改走官方 ACP 服务,目录由那个进程自报)。
   * 对它们，插件静态表是**唯一且一直以来的**来源，界面照旧用它 —— ❌ 不显示任何四态提示。
   * 把这两件事合并成 not-installed 的后果是：装着的 amp 被说成「尚未安装」，模型下拉整个消失。
   */
  | { kind: 'unsupported' }
  /** 装了但没登录。协议把该怎么登也一起回来了，界面直接用它做入口。 */
  /**
   * 这位用户此刻没登录这家 harness。
   *
   * ⚠️ 仍然**带着档位**:未登录 ≠ 这个引擎没有推理强度轴。档位是引擎的固有属性,与登录无关,
   * 而用户此刻完全可能正打算用**咕咕的**模型跑 —— 那条路根本不需要他登录。
   * 这两个字段由第二遍探测(占位凭据)填,读不出来就是空数组。
   * ❌ 不把它并进 `ready`:那会让「没登录」这条事实消失,界面就没法解释为什么没有 BYOK 模型。
   */
  | {
      kind: 'auth-required';
      permissionModes?: { id: string; name: string; description?: string }[];
      reviewerAvailable?: boolean;
      cliVersion?: string;
      authMethods: HarnessAuthMethod[];
      /** The engine's commands, as on `ready`: they do not depend on signing in here. */
      commands?: SessionCommandDefinition[];
      efforts: HarnessModelChoice[];
      selectedEffort: string | null;
      /**
       * #6264 不是「没登录过」,是「登录已失效」:凭据文件还在,可这家最近一次真用时被拒了。
       * 模型目录探针自己判不出这一格(codex 没登录也列得出目录),由界面按登录读数叠上来;界面据此说「重新登录」。
       */
      expired?: boolean;
    }
  /** 装了、登录了，但这次没读出来。界面说原因的类别(`reasonCode`),原文 `reason` 收在可展开处,并给重试。 */
  | {
    kind: 'unavailable'; reason: string; reasonCode?: HarnessCatalogFailure; startupReason?: CodexStartupKind;
    /** Only with `runtime-outdated`: the version read and the floor it is below. */
    upgrade?: { installedVersion: string; supportedFloor: string };
  }
) & { subscriptionGroups?: SubscriptionModelGroup[] };

/**
 * 一次读取为什么没读出来 —— 按**事实的来源**分,每一类都对应探针里一个确定的出口(gugu-dev#1822):
 *  · `stalled` —— 进程活着却 `INACTIVITY_LIMIT_MS` 不出一个字节;
 *  · `exited` —— 答完之前进程退出;`spawn` —— 起不来(ENOENT 另判为没装);
 *  · `protocol` —— initialize / session/new 回了 JSON-RPC 错误;
 *  · `runtime-version` —— 起之前的版本核对没读出版本(`--version` 跑失败);
 *  · `runtime-outdated` —— 读出了版本,低于下限(带 `upgrade`:读到的版本和下限);
 *  · `probe-failed` —— 探针自己抛出(见 `ensureCatalog`)。
 * 落不进任何一类的不编一类:`reasonCode` 缺席,界面只说「读取失败」并给原文。
 */
export type HarnessCatalogFailure = 'probe-failed' | 'stalled' | 'exited' | 'spawn' | 'protocol' | 'runtime-version' | 'runtime-outdated';

/**
 * 起一个 harness 的 ACP 进程。由组合根注入。
 *
 * ❌ 本模块不直接碰 plugin-host / settings / Electron `app`：上一版直接调
 * `resolveLocalAcpSpawnContext`，把整栈拽了进来，单测当场崩在 `app.getPath`。
 * 注入之后这个模块只做「起进程 + 说协议」，在任何 node 环境里都能测。
 */
export type AcpSpawnSpec = {
  /** What the provider declares of its settings: which options are its depth and its permission (`withDeclaredCategories`). */
  liveSettings?: import('@gugu/session-core/agents/plugins').LiveSettingsCapability;
  reviewPermission?: { id: string; cliVersion?: string; filter?: (options: readonly import('@agentclientprotocol/sdk').SessionConfigOption[], context: { cliVersion?: string }) => import('@agentclientprotocol/sdk').SessionConfigOption[] };
  command: string;
  args: string[];
  env: Record<string, string>;
  /** 探针那一条 `session/new` 的 `_meta`(插件的 `acp.catalogProbeSessionMeta`:不装用户 MCP)。 */
  sessionMeta?: Record<string, unknown>;
  /** See `catalogModelsInConfigUpdate` on the plugin's ACP behavior. */
  modelsInConfigUpdate?: boolean;
  modelSource?: 'config-options';
  /** See `withheldCommands` on the plugin's ACP behavior. */
  withheldCommands?: readonly string[];
  /** 插件的 `acp.authenticateWhenAdvertised`:agent 报了这个方法就先认证、再开探针那条会话(与真会话同一条)。 */
  authenticateWhenAdvertised?: { methodId: string; clientAuthMeta: Record<string, unknown> };
  /** `acp.catalogNeedsSignIn`: the account row's sign-in reading; `null` = cannot read. */
  readSignIn?: () => Promise<AgentAuthStatus | null>;
  /** The plugin's `AcpSpawnResult.release`: run once the probe process has stopped. */
  release?: () => void;
};

/** 第二遍探测要叠上去的东西(由宿主按这家的 Chat UI 注入信封生成,见 `harness-catalog-probe-env.ts`)。 */
export type ProbePlatformCredentials = {
  env: Record<string, string>;
  /** Explicit plugin policy: there is no platform route to probe, not a credential failure. */
  skipReason?: 'platform-unsupported';
  sessionMeta?: Record<string, unknown>;
  platform?: AcpPlatformInjection;

};

/**
 * 第二遍探测用的**占位**中转凭据 —— 由**宿主**装进来。
 *
 * ## 为什么是注入而不是直接 import
 *
 * 算这份 env 要用 `engine-injection-contract`(哪家用哪种注入方言)与 `capability-bundle`
 * (方言 → 具体环境变量),两个都住在**宿主 bundle**(`apps/desktop/electron/`)里。
 * 会话页从那边相对路径 import 会被 esbuild 再打一份进来,两份模块各有各的模块级状态 ——
 * `extension-bridge-relay` 就是这么把扩展的五个宿主动词从上线第一天起全弄坏的
 * (而单测因为 mock 掉了那条 import 全程是绿的)。
 * ⇒ 跨这条边界只走注入。
 *
 * `scratchDir` 是这一趟专用的临时目录:要落盘的文档写在这里,探完由这边整目录删掉。
 * 声明支持却生成不出来就**抛**;没装解析器同样抛。只有明确的 platform-unsupported 读数可跳过。
 */
export type ProbePlatformEnvResolver = (pluginId: string, scratchDir: string, model?: string, providerName?: string) => Promise<ProbePlatformCredentials>;

export interface HarnessCatalogLookup {
  /** 此刻手上最好的那份。可能是陈的 —— `refreshing` 会说。 */
  state: HarnessCatalogState;
  /** 后台正在探(这次调用启动的,或已经在跑的那趟)。 */
  refreshing: boolean;
  /** Native initialization or backfill-lease preparation, while this probe is active. */
  preparation?: CodexPreparation;
}
