import type { HarnessPlatform, HarnessWireProtocol } from './platform';
import type {
  AgentConfigRoot,
  AgentInjectionMode,
  HarnessSkills,
  NativeHome,
  HarnessSandbox,
  ShellEnv,
} from './session-bundle-agent-home';
import type { HarnessSelfUpdateControl } from './session-bundle-self-update';
import type { HarnessSessionSurface, McpDeliveryExtra, SurfaceScopedUnitDelivery } from './session-bundle-delivery';
import type { SessionRuntimeCompatibility } from './session-bundle-runtime-compat';
import type {
  SessionpageSessionIntegration,
  SessionpageSessionSurface,
  SessionTuiInterrupt,
  SessionTuiQuestionAnswer,
} from './session-bundle-sessionpage';
import type { AcpConfigRoot, SessionCredentialLifecycleBySurface } from './session-bundle-credential';
import type { SessionCoexistence } from './session-bundle-coexistence';
import type { ExtensionDelivery } from './session-bundle-extension';

/**
 * 投递单元的维度名 —— 与 `SESSION_COEXISTENCE_DIMENSIONS` 同一套路、同一目的:
 * 给「这个概念在抽象里到底有没有槽位」提供一个**编不出来的**判据。
 *
 * `satisfies` 把每一项钉在 `units` 的真实键上,写错一个字母当场不编译。
 * 答案键的维度想声称「我在抽象里有落点」,就得指得出落在哪个具名槽位,
 * 而不是往一张手写字符串表里贴个名字。
 */
type SessionBundleUnitDimension = keyof SessionBundleDescriptor['units'];

export const SESSION_BUNDLE_UNIT_DIMENSIONS = [
  'mcp',
  'env',
  'model',
  'autonomy',
  'promptBlocks',
] as const satisfies readonly SessionBundleUnitDimension[];

export interface SessionBundleDescriptor {
  /**
   * 这一家把设置递给引擎走哪条路 —— **必答，没有默认值**。
   *
   * ⚠️ 按 **harness** 声明，一家一个答案，❌ 不按腿拆：按腿拆会让同一个智能体有两份
   *    互不相干的配置各自漂移；而且一家支持运行时注入，它的协议腿大概率也支持。
   *    「两条腿可以有不同的答案」说的是**怎么注入**，不是**走哪一侧**。
   *
   * ⚠️ ❌ 不许由 `configRoot` 之类别的字段推导出来。属性一旦是推导的，就没有人做过
   *    「这家该走哪一侧」这个决定 —— 想要托管侧顺带提供的某个小能力（如首启状态），
   *    就得声明成托管，于是整份复制被夹带进来（#4834 实测：一夜 70 GB）。
   */
  injectionMode: AgentInjectionMode;
  /**
   * Files and folders of a project this harness runs something from: its settings, hooks, plugins, MCP servers. A sandboxed
   * agent of any harness may not write them, since this one, started outside, would act on them. Always answered; `[]` = none
   * known. Instructions (`AGENTS.md`) are not here: they are words, and the project's own.
   */
  projectSettings: readonly string[];
  /** 平台额度怎么送进这一家(见 `HarnessPlatform`)。**必答**:没接的给 `{ kind: 'unsupported' }`。 */
  platform: HarnessPlatform;
  /** The legacy custom connection can supply credentials while the CLI selects its own model. */
  customModel?: {
    modelOptional?: true;
    /** Upstream protocols the bundled local router (cc-switch-cli) turns into this harness's own wire protocol. */
    convertFrom?: readonly HarnessWireProtocol[];
    evidence: string;
  };
  /** Static credential delivery/recovery capability; lease state belongs to the host runtime. */
  credentialLifecycle?: SessionCredentialLifecycleBySurface;
  /** 见 {@link AcpConfigRoot}。 */
  acpConfigRoot?: AcpConfigRoot;
  surfaces: readonly HarnessSessionSurface[];
  sessionpage: Partial<Record<SessionpageSessionSurface, SessionpageSessionIntegration>>;
  /** 数组中的条件都必须通过,例如同时要求 harness 与它的 Node 解释器版本。 */
  runtimeCompatibility?: Partial<Record<HarnessSessionSurface, SessionRuntimeCompatibility | SessionRuntimeCompatibility[]>>;
  units: {
    mcp: SurfaceScopedUnitDelivery<
      | 'plugin-manifest'
      | 'acp-session'
      | 'process-config'
      | 'workspace-config'
      // 咕咕**从用户当下那份系统级配置生成一份 run-scoped 隔离副本**(source-backed overlay),
      // 再用厂商自己的路径环境变量把引擎指过去。❌ 不改用户的任何配置文件,副本随 run 目录消亡。
      //
      // ⚠️ 与 `'config-file-argv'` 的分工看似重叠,分界是**密钥能不能留在环境里**:那条把整份
      //    MCP 配置当普通文件读(qwen 实测 `parseMcpConfig` 只做 readFile→JSON.parse→校验,
      //    全程无环境变量解析),于是 `Authorization` 只能以**明文**落进 run home —— 撞
      //    session-capability-contract 的「secret value 不进入 argv、静态 artifact」与
      //    「不得把认证字节复制进 run home」。本条走的是厂商的 **settings 加载器**,`${VAR}`
      //    照常展开,令牌因此只存在于子进程环境里。
      //    实测(d15,qwen 0.23.0,2026-09-03,同一份字节的 A/B):
      //      · `--mcp-config <file>` → 线上收到字面串 `${GUGU_PROBE_TOKEN}`;
      //      · `QWEN_CODE_SYSTEM_SETTINGS_PATH=<file>` → 线上收到展开后的真值;
      //      · 且与用户自己的 `~/.qwen/settings.json` **合并** —— 用户自己那台 MCP server
      //        照常被 spawn(阳性对照),不是替换。
      // ⚠️ 用它必须**同时**把厂商的 system-defaults 路径钉回平台默认值:qwen 的
      //    `getSystemDefaultsPath()` 是从 system settings 路径的**目录**推出来的,只改前者会把
      //    管理员那份 `system-defaults.json` 一起顶掉。
      | 'system-config-overlay'
      // 咕咕写进**自己那份配置根**里的配置文件(独立 home)。见下面 `'config-file'` 的说明。
      | 'config-file'
      // 咕咕把会话级 MCP 配置写成 run-scoped 文件,再用**厂商自己的会话参数**把引擎指过去
      // (终端腿专用)。不碰用户的配置文件,payload 随 run
      // 目录消亡,不需要固定名/幂等/占位符那套 writer 纪律。与 `'process-config'` 的区别
      // 镜像 promptBlocks 的 `'prompt-file-argv'`:argv 里只有一个路径指针,正文在 artifact
      // 里 —— 只声明 argv 会让读的人以为配置正文在命令行里(顺带把 Authorization 值暴露进
      // ps)。首个消费者 copilot 1.0.82 的 `--additional-mcp-config @<file>`(发行字节
      // :7403892 "augments config from ~/.copilot/mcp-config.json for this session";
      // 连接侧实测 2026-09-01:隔离 COPILOT_HOME + 假 provider 端点,-p 与交互 pty 两模式
      // 均完成 server/discover→initialize→initialized→tools/list 四连,Authorization 头
      // 逐请求在场;无 flag 阴控 0 命中)。
      | 'config-file-argv'
      // Session-scoped registration through a harness extension event; the extension owns the
      // client and receives only a runtime declaration, never a persisted MCP config.
      | 'extension-event',
      McpDeliveryExtra
    >;
    env: SurfaceScopedUnitDelivery<'child-process'>;
    model: SurfaceScopedUnitDelivery<
      | 'session-config'
      | 'process-config'
      | 'argv'
      // 咕咕把模型写进**自己那份配置根**里的配置文件(独立 home)。
      // ⚠️ 与 'process-config' 的区别不是形式而是**能力**:有些引擎的模型元数据
      // (kimi 的 `support_efforts` —— 决定思考控件长成档位还是开关)**只**在配置文件里有,
      // env/argv 根本没有对应的键。套错通道会让「声明了档位却恒是开关」静默通过。
      // ⚠️ 它**不写用户的**配置文件 —— 那是 behavior `agent-config-boundary` 的红线;
      // 落点由 `TomlOverlay` 钳在咕咕的地盘里。
      | 'config-file'
      // run-scoped 的隔离副本(source-backed)+ 厂商自己的路径环境变量。
      // ⚠️ 加进这一维的理由是**能力**,与 `'config-file'` 那条同构:
      //    环境变量/argv 只表达得了**一条**模型,而「这条会话还能换到哪几条」是一个**列表** ——
      //    只有文件写得下。qwen 的终端腿就是这样:选中的那条走三个 OpenAI 变量,
      //    整组可切模型进它自己的 `modelProviders`(与本家 MCP 同一份 settings 副本)。
      //    ⇒ 套 `'config-file'` 会说错落法(那条填 tomlOverlays/artifacts,这条填 jsonOverlays/env)。
      | 'system-config-overlay'
    >;
    // 'config-file':档位写进咕咕自己目录里的一份会话配置文件(dsh:`--patch` 里的权限插件行)。
    autonomy: SurfaceScopedUnitDelivery<'session-mode' | 'process-config' | 'argv' | 'config-file'>;
    promptBlocks: SurfaceScopedUnitDelivery<
      | 'system-meta'
      | 'developer-instructions'
      | 'argv-append'
      // 咕咕写一份提示档到**自己的目录**,再用启动参数把引擎指过去(终端腿专用 ——
      // 协议腿递不进启动参数)。⚠️ 与 'argv-append' 的区别是它**同时**产出 artifact:
      // 只声明 argv 会让读的人以为提示词正文在命令行里,其实命令行里只有一个路径。
      // ⚠️ 与 'session-prompt-file' 的区别是指针走 argv 不走 env —— 那条的 env
      // 「有没有提示都会设」,这条的 argv 只在真有提示时才追加,判据看得见兑现。
      | 'prompt-file-argv'
      // behavior `agent-context-injection` 的**第 ③ 块**:走用户级载体的会话级系统提示词。
      //
      // 有的 harness 就是不接受系统提示词注入,那这段话只能以**用户级提示词的身份**
      // 进到这一轮的输入里。⚠️ **这不是降级**,是那类 harness 的正常形态 —— 身份、作者、
      // 生命周期一样没变,变的只是走哪根管子,所以呈现也不变:**照样不展示给用户**。
      //
      // ⚠️ **这条通道替掉了曾经的 `first-turn-hidden-context`(2026-08-27 删除)。**
      // 那条的名字说的是 A(首轮的隐藏上下文),实现的却是 B —— `session/new` 的
      // `_meta.systemPrompt.append`,咕咕**自己的**约定、不是 ACP 协议字段,只有咕咕给 codex
      // 写的 shim 与 claude 的适配器在读;厂商原生的 ACP server 收下即丢(copilot 实测 0/6,
      // 阳性对照 6/6)。名实不符让四家在它上面挂了「已送到」却一个字没送,而判据只问
      // 「这一格填了没有」、不问「这根管子对这家通不通」,于是一路绿。
      // ⇒ 删掉它、四家改走本条。走系统位的那两家有自己的通道名
      //   (`system-meta` / `developer-instructions`),不受影响。
      // ❌ 别再造一条「名字描述意图、实现是另一回事」的通道:那正是这次要修掉的东西。
      //
      // ⚠️ 只有**这一轮的输入由咕咕组装**的腿够得着(协议腿)。终端腿不适用:那里咕咕
      // 只能替用户「打字」,打进去会原样铺在他眼前。
      | 'session-context'
      | 'process-config'
      | 'extension-event'
      // 引擎启动时从一份**咕咕写出来的文件**读系统提示（文件落在 run-scoped home，
      // 由一个 env 指过去）。⚠️ 与 'process-config' 的区别是判据能不能看见兑现：
      // 那条只看 argsAppend/env，而这类通道的 env（home 路径）**有没有提示都会设**，
      // 真正随提示变的是 artifacts。套错通道 ⇒ 「声明 native 却什么都没投递」静默通过。
      | 'session-prompt-file'
      // 引擎**每次调模型之前**跑一个钩子,钩子的输出可以往这一次调用里插一条不落进历史、
      // 不上屏的消息(Antigravity `agy`:PreInvocation 钩子回 `injectSteps:[{ephemeralMessage}]`,
      // 官方 https://antigravity.google/docs/hooks#preinvocation)。咕咕把那段输出写成一份
      // run-scoped 文件(artifacts),用一个 env 把钩子指过去(env)—— 钩子文件是两条腿共用的,
      // 会话事实只能走这次 spawn 的环境。
      // ⚠️ 与 'session-prompt-file' 的区别是**生命周期**:那条在启动时读一次、之后随会话记录走;
      //    这条每次调用都现插、从不进历史 ⇒ 续跑时也必须重新投递(宿主据此在续跑时照带身份块,
      //    见 `promptBlocksReplayedEverySpawn`)。
      | 'hook-ephemeral'
    >;
  };
  extension: ExtensionDelivery;
  /**
   * 共处能力的**子类声明** —— 只写这一家咕咕**真接通了**的那几维,其余落回
   * `BASE_SESSION_COEXISTENCE`(= 尚未接通)。读取一律经 `resolveSessionCoexistence`,
   * ❌ 别直接读这个字段,那样会把「没覆盖」误当成「没有该维度」。
   *
   * 可选是为了让各家能各自上线,不是为了可以不管:考卷按 #3889 的官方证据逐格对账,
   * 「厂商有、这里还落在基类」会被记成欠账并要求收敛。
   */
  coexistence?: Partial<SessionCoexistence>;
  /**
   * TUI 腿的中断键 —— 声明它,`coexistence.pause` 才允许 `interrupt-key`(考卷 `tui-coexistence-conformance`
   * 双向钉住:声明了键位就必须声明 pause,声明了 pause 就必须有键位)。
   *
   * 为什么落在 descriptor 而不是 behavior:它是一条**事实声明**(这一家的中断键是什么),不是
   * 一段可执行策略。宿主拿它展开成 pty 写入序列(`tuiInterruptWrites`),各家不写代码。
   *
   * ⚠️ 类型见 `SessionTuiInterrupt`:`evidence` 是必填的厂商出处 —— 键位填错的代价是**杀掉用户的会话**
   * 却在界面上报「已暂停」,所以没取证就别声明。
   */
  sessionTuiInterrupt?: SessionTuiInterrupt;
  /** 终端提问选择器能从咕咕的提问卡回答(#6798、#7035),见 `SessionTuiQuestionAnswer`。没声明的家,提问只能在终端里答。 */
  sessionTuiQuestionAnswer?: SessionTuiQuestionAnswer;
  /**
   * 这家的配置根 —— 声明了就走独立 home(见 `AgentConfigRoot`)。
   * 不声明 = 这家沿用用户的配置根,咕咕不为它另持一份。
   */
  configRoot?: AgentConfigRoot;
  /** 见 `NativeHome`。 */
  nativeHome?: NativeHome;
  /** 见 `HarnessSkills`。 */
  skills?: HarnessSkills;
  /** 见 `ShellEnv`。 */
  shellEnv?: ShellEnv;
  /** Declared once this harness has been run inside the sandbox; absent = the switch stays off for it. */
  sandbox?: HarnessSandbox;
  /**
   * 这家怎么在**会话级**关掉一台 MCP server(spec `mcp-session-toggle`,`/mcp` 面板用)。
   *
   * ⚠️ **不声明 = 咕咕对这家还没有已证实的关闭通道** ⇒ 面板把这家的开关置灰并说明原因。
   * 这个默认是有意的:一个**猜**出来的方言写进 spawn,表现是「界面说关了、工具表纹丝不动」,
   * 而且不会有任何报错。宁可如实说「还没办法」,也不要一个静默失效的开关。
   *
   * 已实测三家(2026-09-06,临时 HOME + 裸 ACP,判据是探针 server 自己的
   * `initialize` / `tools/list` 账本 —— harness 自己发的,与模型想不想用无关):
   * - `config-content-enabled`:进程配置文档里逐台 `enabled: false`(与用户配置合并)
   * - `config-arg-enabled`:spawn 参数逐台 `<prefix>.<名>.enabled=false`
   * - `disallowed-tools`:harness 自己的工具黑名单逐台摘掉(claude 的 `disallowedTools`,2026-10-07 实测)
   */
  mcpToggle?: {
    dialect: 'config-content-enabled' | 'config-arg-enabled' | 'disallowed-tools';
    /** `config-arg-enabled` 专用的键前缀(如 `mcp_servers`)。❌ 不给默认值:猜错=静默失效。 */
    configArgPrefix?: string;
    /**
     * 用户在这一家上能表达到多细。缺省 `per-server`。
     *
     * `'all-or-none'` = 关掉任何一台 ⇒ 用户配置里的那一整组都不装载。
     * claude 过去是这一格,而成因**在咕咕这一侧**:接管之后能递回去的只有咕咕自己那台,
     * 因为 `SessionMcpServer` 过去只能表达 HTTP + 至多一个 Authorization 头,
     * 而用户的 server 多半是 stdio。⇒ 把那个类型拓成 `stdio | http` 之后这里就能翻成逐台。
     *
     * ⚠️ 面板必须按它换形状:整组的家只渲染**一个**开关,
     * ❌ 不许渲染 N 个 —— 那会让用户以为只关了一台,而实际另外几台也没了。
     */
    granularity?: 'per-server' | 'all-or-none';
  };
  /**
   * 这一家在咕咕起的会话里怎么关掉它**自己的**自更新(#6186,owner 2026-09-22 拍板「关掉」)。
   * 宿主经 `harnessSelfUpdateLaunch` 读它,在启动这一家的那几处统一施加;❌ 各 spawn 点按家另写。
   * 不声明 = 咕咕还没核过这一家。形状与判据见 `HarnessSelfUpdateControl`。
   */
  selfUpdate?: HarnessSelfUpdateControl;
  /**
   * Turn off what this harness sends to its vendor by itself (telemetry, transcript upload): sessions
   * carry Gugu chat content and identity. Read through `harnessPinnedEnv`, so every process Gugu starts
   * for this harness gets it, not just the session. Not declared = not checked for this harness.
   */
  vendorDataOff?: { env: Readonly<Record<string, string>>; evidence: string };
  /**
   * The variable that stops a serve process reading workspace config. The serve/attach adapter sets it when
   * the cwd is Gugu's own task home. Named per harness: a fork ignores another brand's variable silently.
   */
  projectConfigDisableEnv?: string;
}

// ⚠️ 先把 `per-surface` 那一支剥掉再取 channel：直接对 `SurfaceScopedUnitDelivery` 做
//    `infer` 会因为多了一支不带 `channel` 的成员而推不出来（静默塌成 never，
//    于是 `SessionBundleNativeChannel` 变空、物化字段表的 satisfies 反而全绿）。
type DeliveryChannel<T> = Extract<T, { kind: 'native'; channel: string }> extends {
  channel: infer Channel;
}
  ? Channel
  : never;

export type SessionBundleNativeChannel = DeliveryChannel<
  SessionBundleDescriptor['units'][keyof SessionBundleDescriptor['units']]
>;

export type SessionMaterializationField =
  | 'argsAppend'
  | 'env'
  | 'threadConfig'
  | 'threadStart'
  | 'acp'
  | 'prompt'
  | 'configMerges'
  | 'artifacts'
  | 'tomlOverlays'
  | 'jsonOverlays';

/** The contract-level source of truth for which materialization fields each native channel fills. */
export const SESSION_BUNDLE_CHANNEL_MATERIALIZATION_FIELDS = {
  'plugin-manifest': ['artifacts', 'env', 'tomlOverlays'],
  'acp-session': ['acp'],
  'process-config': ['argsAppend', 'env', 'threadConfig', 'threadStart'],
  // 咕咕在**自己那份配置根**里写的配置文件。三种落法都算:TOML 走 overlay(要与已有内容合并),
  // JSON 整份重写走 artifact,JSON 要与已有内容 key 级合并时走 jsonOverlay(`conflict: 'gugu-owns'`,
  // 源与目标同一份托管文件 —— Antigravity 终端腿的 `mcp_config.json`:那份是从用户 `~/.gemini` 带过来的,
  // 里面有用户自己的 server,整份重写会把它们抹掉)。⚠️ 它**不写用户的**文件 —— 落点由 overlay /
  // artifact 钳在咕咕的地盘里(`within(guguHome, …)`),那是 behavior `agent-config-boundary` 的红线。
  'config-file': ['tomlOverlays', 'artifacts', 'jsonOverlays'],
  // run-scoped 配置文件 + argv 路径指针(mcp 单元的 'prompt-file-argv' 对应物,见 union 注释)。
  'config-file-argv': ['artifacts', 'argsAppend'],
  'workspace-config': ['configMerges', 'artifacts'],
  // run-scoped 隔离副本(source-backed)+ 厂商自己的路径环境变量。两格缺一不可:
  // 只产 overlay 不设 env = 写了一份没人读的文件;只设 env 不产 overlay = 把引擎指向不存在的路径。
  'system-config-overlay': ['jsonOverlays', 'env'],
  'child-process': ['env'],
  'session-config': ['env', 'acp'],
  argv: ['argsAppend'],
  'session-mode': ['acp'],
  'system-meta': ['acp'],
  'developer-instructions': ['prompt'],
  'argv-append': ['argsAppend'],
  'prompt-file-argv': ['artifacts', 'argsAppend'],
  'session-context': ['prompt'],
  'extension-event': ['env'],
  'session-prompt-file': ['artifacts', 'env'],
  'hook-ephemeral': ['artifacts', 'env'],
} as const satisfies Record<SessionBundleNativeChannel, readonly SessionMaterializationField[]>;
