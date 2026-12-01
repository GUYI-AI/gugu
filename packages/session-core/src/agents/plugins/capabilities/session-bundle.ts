import type { HarnessPlatform, HarnessWireProtocol } from './platform';
import type { IPlatformModelBehavior } from './platform-model';
import type { McpServer } from '@agentclientprotocol/sdk';
import semver from 'semver';
import { definePluginCapability } from '@gugu/session-shared/plugins';
import z from 'zod';
import type {
  AgentConfigRoot,
  AgentFirstRunState,
  AgentInjectionMode,
  HarnessSkills,
  NativeHome,
  ShellEnv,
} from './session-bundle-agent-home';
import type { HarnessSelfUpdateControl } from './session-bundle-self-update';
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
import {
  resolveUnitDelivery,
  type Degradation,
  type HarnessSessionSurface,
  type McpDeliveryExtra,
  type SurfaceScopedUnitDelivery,
} from './session-bundle-delivery';
import { matchesRuntimeCompatibility, type SessionRuntimeCompatibility } from './session-bundle-runtime-compat';
import { citedEvidenceSchema, hasCitedEvidence } from './session-bundle-evidence';
import {
  declaresSessionTuiLeg,
  type SessionpageSessionIntegration,
  type SessionpageSessionSurface,
  type SessionTuiHostAdapter,
  type SessionTuiInterrupt,
  type SessionTuiQuestionAnswer,
} from './session-bundle-sessionpage';
import type {
  AcpConfigRoot,
  SessionCredentialLifecycle,
  SessionCredentialLifecycleBySurface,
} from './session-bundle-credential';
import type { SessionCoexistence } from './session-bundle-coexistence';
import type { ExtensionDelivery, ExtensionSkill } from './session-bundle-extension';
import {
  MODEL_CONFIG_DIALECTS,
  type SessionAutonomyCapability,
  type SessionMcpServer,
  type SessionModelCapability,
  type SessionPromptBlocks,
} from './session-bundle-model';

export type {
  AgentConfigRoot,
  AgentConfigRootCarryExclusion,
  AgentConfigRootSeedFile,
  AgentFirstRunState,
  AgentFirstRunStateContext,
  AgentFirstRunStateFormat,
  AgentHomeGroupId,
  AgentHomeImportGroup,
  AgentHomeImportPath,
  AgentInjectionMode,
  HarnessSkills,
  NativeHome,
  ShellEnv,
} from './session-bundle-agent-home';
export type { HarnessSelfUpdateControl, HarnessSessionChannelKind } from './session-bundle-self-update';
export type {
  CapabilityPackage,
  DirectorySymlinkOverlay,
  GeneratedArtifact,
  GeneratedSymlink,
  JsonMerge,
  JsonOverlay,
  RetiredArtifact,
  TomlOverlay,
} from './session-bundle-artifacts';
export {
  resolveUnitDelivery,
  unitDeliveryIsNativeAnywhere,
  unitDeliveryIsNativeEverywhere,
  type Degradation,
  type HarnessSessionSurface,
  type McpDeliveryExtra,
  type SurfaceScopedUnitDelivery,
  type UnitDelivery,
} from './session-bundle-delivery';
export { matchesRuntimeCompatibility, type SessionRuntimeCompatibility } from './session-bundle-runtime-compat';
export { citedEvidenceSchema, EVIDENCE_CITATION_PATTERN, hasCitedEvidence } from './session-bundle-evidence';
export {
  declaredInjectionTiming,
  declaresSessionTuiLeg,
  type SessionpageHostAdapter,
  type SessionpageInjectionDeclaration,
  type SessionpageInjectionTiming,
  type SessionpageSessionIntegration,
  type SessionpageSessionSurface,
  type SessionTuiDeliveryToolNames,
  type SessionTuiHostAdapter,
  type SessionTuiInterrupt,
  type SessionTuiQuestionAnswer,
} from './session-bundle-sessionpage';
export type {
  AcpConfigRoot,
  SessionCredentialLifecycle,
  SessionCredentialLifecycleBySurface,
} from './session-bundle-credential';
export {
  BASE_SESSION_COEXISTENCE,
  resolveSessionCoexistence,
  SESSION_COEXISTENCE_DIMENSIONS,
  type SessionCoexistence,
  type SessionCoexistenceDimension,
} from './session-bundle-coexistence';
export {
  extensionSkillFolderName,
  mountsExtensionSkillsNatively,
  type ExtensionDelivery,
  type ExtensionSkill,
} from './session-bundle-extension';
export {
  MODEL_CONFIG_DIALECT,
  MODEL_CONFIG_DIALECTS,
  type ModelConfigDialect,
  type PlatformCallableRoutes,
  type SessionAutonomyCapability,
  type SessionMcpServer,
  type SessionModelCapability,
  type SessionPromptBlocks,
} from './session-bundle-model';

/**
 * 这一家这条腿收不收咕咕经能力包送的 MCP、收哪几种传输(资源库 → MCP 勾选与送达都按它算)。
 * 没有 descriptor、没声明这条腿、或者 `units.mcp` 在这条腿上不是 native = 收不到。
 */
export function sessionMcpDeliveryOn(
  descriptor: Pick<SessionBundleDescriptor, 'surfaces' | 'units' | 'sessionpage'> | undefined,
  leg: 'acp' | 'tui'
): { channel: false } | { channel: true; transports: readonly ('stdio' | 'http')[] } {
  if (!descriptor) return { channel: false };
  // app-server 那类家(codex)的终端腿挂在 `app-server` 这个 surface 上(`declaresSessionTuiLeg`)。
  const surface: HarnessSessionSurface =
    leg === 'tui' && !descriptor.surfaces.includes('tui') && declaresSessionTuiLeg(descriptor) ? 'app-server' : leg;
  if (!descriptor.surfaces.includes(surface as never)) return { channel: false };
  const delivery = resolveUnitDelivery(descriptor.units.mcp, surface);
  if (delivery.kind !== 'native') return { channel: false };
  return { channel: true, transports: delivery.transports ?? ['stdio', 'http'] };
}

/**
 * 这条腿上的会话提示块是不是**每次起进程都要重新投递**。
 *
 * 别的通道把提示块在新建时交出去、之后随引擎自己的会话记录走,续跑时再递一遍就是重复;
 * `'hook-ephemeral'` 每次调用现插、从不进历史 —— 续跑时不递,身份就没了。
 * 宿主据此决定续跑时带不带身份块,❌ 别在调用点按 provider 名字分支。
 */
export function promptBlocksReplayedEverySpawn(
  descriptor: Pick<SessionBundleDescriptor, 'surfaces' | 'units'>,
  surface: HarnessSessionSurface
): boolean {
  if (!descriptor.surfaces.includes(surface as never)) return false;
  const delivery = resolveUnitDelivery(descriptor.units.promptBlocks, surface);
  return delivery.kind === 'native' && delivery.channel === 'hook-ephemeral';
}

/** Resolve the static credential lifecycle declaration for one provider surface. */
export function resolveSessionCredentialLifecycle(
  descriptor: SessionBundleDescriptor,
  surface: HarnessSessionSurface,
): SessionCredentialLifecycle | null {
  return descriptor.credentialLifecycle?.[surface] ?? null;
}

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

/** 宿主启动这一家时要带上的关自更新 env / argv —— 宿主侧的唯一读法。 */
export function harnessSelfUpdateLaunch(
  descriptor: Pick<SessionBundleDescriptor, 'selfUpdate'>
): { env: Readonly<Record<string, string>>; args: readonly string[] } {
  const control = descriptor.selfUpdate;
  if (control?.kind === 'session-env') return { env: control.env, args: [] };
  if (control?.kind === 'session-argv') return { env: {}, args: control.args };
  return { env: {}, args: [] };
}

/** Env Gugu pins for every process of this harness; it beats the user's own values (see `composeAgentSpawnEnv`). */
export function harnessPinnedEnv(
  descriptor: Pick<SessionBundleDescriptor, 'selfUpdate' | 'vendorDataOff'>
): Readonly<Record<string, string>> {
  return { ...harnessSelfUpdateLaunch(descriptor).env, ...descriptor.vendorDataOff?.env };
}

/**
 * opencode event-module acp 的已知下界。
 *
 * 取 `1.18.0` —— 这条集成是在 opencode `1.18.x` 上做出来的，minor 边界是 semver 里唯一带
 * 含义的分界；`1.17.x` 属于另一个 minor，接口差异没证据可依。
 *
 * ⚠️ ❌ 别把下界抬到「我们碰巧测过的那一版」：那正是这条闸上一版的死法 —— 它钉死
 * `1.18.18`，理由只是当时那台机器装的是它，结果装 `1.18.16` 的人和升到 `1.18.19` 的人**一起**
 * 被拒，composer 里连模型清单都读不出来。上游两三天发一个 patch，这种下界每发一次版就作废一次。
 * 上移它的唯一判据是「某个版本实测坏了」，不是「我们换了台机器测」。
 */
const SUPPORTED_EVENT_MODULE_SESSION_ACP_RUNTIME: Extract<SessionRuntimeCompatibility, { kind: 'semver-supported-floor' }> = {
  kind: 'semver-supported-floor',
  supportedFloor: '1.18.0',
  versionArgs: ['--version'],
};

/** Return the supported runtime floor required by this structural adapter shape. */
export function requiredExactRuntimeCompatibility(
  descriptor: SessionBundleDescriptor,
  surface: HarnessSessionSurface,
): Extract<SessionRuntimeCompatibility, { kind: 'semver-supported-floor' }> | null {
  return surface === 'acp'
    && descriptor.extension.kind === 'event-module'
    && descriptor.extension.format === 'opencode'
    ? SUPPORTED_EVENT_MODULE_SESSION_ACP_RUNTIME
    : null;
}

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

const degradationSchema = z.object({
  code: z.enum(['unsupported-channel', 'violates-zero-residue', 'upstream-broken', 'unverified']),
  reason: z.string().min(1),
});

const deliverySchema = <const C extends readonly [string, ...string[]], X extends z.ZodRawShape = {}>(
  channels: C,
  extra: X = {} as X
) =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('native'), channel: z.enum(channels), ...extra }),
    z.object({ kind: z.literal('none'), degraded: degradationSchema }),
  ]);

/**
 * ⚠️ `per-surface` 这一支**必须**在 schema 里,不能只有 TS 类型 —— 与下面 `coexistence`
 * 那条同一个坑:`framework.ts` 存的是 `parsed.data`,schema 里少一支,按腿写的声明会在
 * 运行时**静默塌成解析失败或字段消失**,而 tsc 与源码都看着好好的。
 *
 * ⚠️ 只给 `units` 用,`coexistence` 仍用上面那个单值的 `deliverySchema`。
 */
const surfaceScopedDeliverySchema = <const C extends readonly [string, ...string[]], X extends z.ZodRawShape = {}>(
  channels: C,
  extra: X = {} as X
) =>
  z.union([
    deliverySchema(channels, extra),
    z.object({
      kind: z.literal('per-surface'),
      surfaces: z
        .object({
          'acp': deliverySchema(channels, extra).optional(),
          'tui': deliverySchema(channels, extra).optional(),
          'app-server': deliverySchema(channels, extra).optional(),
        })
        .strict(),
    }),
  ]);

const extensionDeliverySchema = z.union([
  z.object({
    kind: z.literal('declarative-bundle'),
    format: z.enum(['claude', 'codex']),
    activation: z.enum(['session-dir', 'isolated-home', 'skill-roots']),
    carries: z.object({
      mcp: z.enum(['manifest', 'none']),
      skills: z.literal('manifest'),
      hooks: z.enum(['manifest', 'none']),
    }),
  }),
  z.object({
    kind: z.literal('event-module'),
    format: z.literal('opencode'),
    scope: z.literal('workspace'),
    carries: z.object({
      mcp: z.literal('none'),
      skills: z.literal('none'),
      systemPrompt: z.literal('none'),
      hooks: z.literal('module'),
    }),
  }),
  z.object({
    kind: z.literal('event-module'),
    format: z.literal('pi'),
    scope: z.literal('workspace'),
    carries: z.object({
      mcp: z.literal('none'),
      skills: z.literal('none'),
      systemPrompt: z.literal('module'),
      hooks: z.literal('module'),
    }),
  }),
  z.object({ kind: z.literal('none'), degraded: degradationSchema }),
]);

/** 提问回答的 schema:取消键非空(空串写进 pty 是无声的 no-op),节拍两个数为正,evidence 规则同中断键。 */
const sessionTuiQuestionAnswerSchema = z.object({
  cancel: z.string().min(1),
  settleMs: z.number().int().positive(),
  maxWaitMs: z.number().int().positive(),
  evidence: z.string().min(1),
}).strict().superRefine((answer, ctx) => {
  if (!hasCitedEvidence(answer.evidence)) {
    ctx.addIssue({
      code: 'custom',
      path: ['evidence'],
      message: 'tui question answer evidence must cite a checkable source: a URL, or owner/repo@<sha>.',
    });
  }
});

/**
 * 中断键的 schema。三条约束都对应一个真会发生的坏声明:
 * - `sequence` 非空:空串写进 pty 是无声的 no-op,界面照报「已暂停」。
 * - `presses >= 1`:0 次 = 声明了却什么都不发。
 * - `presses > 1` 必须带 `intervalMs`:连着写两个字节多半被引擎当成一次按键,双击语义失效。
 * - `evidence` 带可复核坐标:见 `hasCitedEvidence` —— 非空挡不住「实测」这类无从复核的话。
 */
const sessionTuiInterruptSchema = z.object({
  sequence: z.string().min(1),
  presses: z.number().int().min(1).optional(),
  intervalMs: z.number().int().positive().optional(),
  evidence: z.string().min(1),
}).strict().superRefine((interrupt, ctx) => {
  if (!hasCitedEvidence(interrupt.evidence)) {
    ctx.addIssue({
      code: 'custom',
      path: ['evidence'],
      message:
        'tui interrupt evidence must cite a checkable source: a URL, or owner/repo@<sha>. '
        + 'Prose such as "实测" is not a citation.',
    });
  }
  if ((interrupt.presses ?? 1) > 1 && interrupt.intervalMs === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['intervalMs'],
      message: 'tui interrupt with presses > 1 must declare intervalMs',
    });
  }
});

/**
 * ⚠️ `envVar` 与 `userPath` 都不许为空:两者缺一,独立 home 要么算不出路径、
 * 要么递不进子进程,而两种失败都是**静默**的(会话照常起,只是读了错的那份配置)。
 */
const importPathSchema = (sibling: boolean) => z.string().min(1).refine((path) =>
  !path.startsWith('/') && !/^[A-Za-z]:/.test(path) && !path.includes('\\')
  && (!path.split('/').includes('..') || sibling && /^\.\.\/[^/]+$/.test(path)),
{ message: 'Import paths must stay inside the declared root (or name one declared sibling file)' });

const agentConfigRootSchema = z
  .object({
    envVar: z.string().min(1),
    injectEnv: z.boolean().optional(),
    // ⚠️ 必须是 **home 相对**:绝对路径会让影子 home 那一层失效(`join` 直接跳到根),
    //    `..` 会让复制的目标落到影子 home 外面 —— 两种都是往用户机器上乱写。
    userPath: z
      .string()
      .min(1)
      .refine(
        (path) =>
          !path.startsWith('/') &&
          !/^[A-Za-z]:/.test(path) &&
          !path.split(/[/\\]/).includes('..'),
        { message: 'configRoot.userPath 必须是 home 相对路径,❌ 绝对路径、❌ `..`' }
      ),
    evidence: z.string().min(1),
    importGroups: z.array(z.object({
      id: z.enum(['settings', 'hooks', 'mcp', 'rules', 'skills', 'agents', 'models']),
      paths: z.array(z.union([importPathSchema(true), z.object({
        path: importPathSchema(true),
        keys: z.array(z.string().min(1)).optional(),
        omitKeys: z.array(z.string().min(1)).optional(),
        target: importPathSchema(false).optional(),
        isLegacyGeneratedTarget: z.custom<(existing: string) => boolean>((value) => typeof value === 'function').optional(),
      }).strict()])),
      evidence: z.string().min(1),
    }).strict()),
    credentialPaths: z.array(z.object({ path: z.string().min(1), evidence: z.string().min(1) }).strict()),
    // ⚠️ **必答,但允许为空**:空数组 = 「这一家的配置根里没有派生物,全都要带」,
    //    那是个合法答案;而字段缺省 = 没人看过这一家的配置根里有什么。
    //    ❌ 别再给它 `.min(1)`:那会逼着为了满足 schema 去编一条排除项。
    carryExclusions: z.array(
      z
        .object({
          // 与 userPath / seedFiles 同一把尺子:逃出配置根就是在描述别人机器上的东西。
          path: z
            .string()
            .min(1)
            .refine(
              (path) =>
                !path.startsWith('/') &&
                !/^[A-Za-z]:/.test(path) &&
                !path.split(/[/\\]/).includes('..'),
              { message: 'configRoot.carryExclusions[].path 必须相对配置根,❌ 绝对路径、❌ `..`' }
            ),
          evidence: z.string().min(1),
          upgradeHistory: z.boolean().optional(),
        })
        .strict()
    ),
    historySession: z.custom<NonNullable<AgentConfigRoot['historySession']>>((value) => typeof value === 'function').optional(),
    legacyCleanup: z.array(z.object({
      path: importPathSchema(false),
      update: z.custom<NonNullable<AgentConfigRoot['legacyCleanup']>[number]['update']>((value) => typeof value === 'function'),
    }).strict()).optional(),
    seedFiles: z
      .array(
        z
          .object({
            // 与 userPath 同一把尺子:种子文件也是往磁盘上写,逃出配置根就是往用户机器上乱写。
            path: z
              .string()
              .min(1)
              .refine(
                (path) =>
                  !path.startsWith('/') &&
                  !/^[A-Za-z]:/.test(path) &&
                  !path.split(/[/\\]/).includes('..'),
                { message: 'configRoot.seedFiles[].path 必须相对配置根,❌ 绝对路径、❌ `..`' }
              ),
            content: z.string(),
            evidence: z.string().min(1),
          })
          .strict()
      )
      .optional(),
    firstRunState: z
      .array(
        z
          .object({
        relPath: z.union([z.string().min(1), z.custom<AgentFirstRunState['relPath']>((value) => typeof value === 'function')]),
            format: z.enum(['json', 'toml', 'doc']),
            entries: z.custom<AgentFirstRunState['entries']>((value) => typeof value === 'function'),
            evidence: z.string().min(1),
          })
          .strict()
      )
      .optional(),
  })
  .strict();

/**
 * ⚠️ 与 `coexistence`/`sessionTuiInterrupt` 同一个坑:schema 里少这一支,
 * 声明会在运行时被 zod **静默 strip**(framework.ts 存 `parsed.data`)——源码写着、tsc 绿、
 * 读出来恒 undefined,内核于是永远按 idle-only 兜底,一条判据都不会红。
 */
const sessionpageInjectionDeclarationSchema = z.object({
  timing: z.enum(['next-tool-call', 'idle-only']),
  evidence: z.string().min(1),
  deviations: z.string().min(1).optional(),
}).strict().superRefine((declaration, ctx) => {
  if (!hasCitedEvidence(declaration.evidence)) {
    ctx.addIssue({
      code: 'custom',
      path: ['evidence'],
      message:
        'sessionpage injection timing evidence must cite a checkable source: a URL, or owner/repo@<sha>. '
        + 'Prose such as "实测" is not a citation; an undeclared slot already defaults to idle-only.',
    });
  }
});

const harnessSelfUpdateControlSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('session-env'),
    env: z.record(z.string().min(1), z.string()).refine((env) => Object.keys(env).length > 0, {
      message: 'session-env self-update control must name at least one variable',
    }),
    evidence: citedEvidenceSchema('self-update'),
  }).strict(),
  z.object({
    kind: z.literal('session-argv'),
    args: z.array(z.string().min(1)).min(1),
    evidence: citedEvidenceSchema('self-update'),
  }).strict(),
  z.object({
    kind: z.literal('upstream-blocked'),
    evidence: citedEvidenceSchema('self-update'),
  }).strict(),
]);

const sessionpageTerminalInputDeclarationSchema = z.object({
  submitSeparationMs: z.number().int().positive(),
  evidence: z.string().min(1),
  measurement: z.string().min(1),
}).strict().superRefine((declaration, ctx) => {
  if (!hasCitedEvidence(declaration.evidence)) {
    ctx.addIssue({
      code: 'custom',
      path: ['evidence'],
      message:
        'sessionpage terminal input evidence must cite a checkable source: a URL, or owner/repo@<sha>. '
        + 'An undeclared slot already means "no separation needed", so an uncited one buys nothing.',
    });
  }
});

const sessionpagePromptInputDeclarationSchema = z.object({
  multiline: z.enum(['bracketed-paste', 'plain']),
  evidence: z.string().min(1),
}).strict().superRefine((declaration, ctx) => {
  if (!hasCitedEvidence(declaration.evidence)) {
    ctx.addIssue({
      code: 'custom',
      path: ['evidence'],
      message: 'sessionpage prompt input evidence must cite a checkable source',
    });
  }
});

const sessionpageSessionIntegrationSchema = z.object({
  identity: z.enum(['addressable', 'none']),
  messageTransport: z.enum(['router', 'local-session', 'none']),
  inbound: z.enum(['deliverable', 'none']).optional(),
  terminalInput: sessionpageTerminalInputDeclarationSchema.optional(),
  promptInput: sessionpagePromptInputDeclarationSchema.optional(),
  hostAdapter: z.enum([
    'claude-rendezvous-v1',
    'codex-app-server-v1',
    'kimi-web-rest-v1',
    'droid-daemon-v1',
    'opencode-serve-attach-v1',
  ]).optional(),
  injection: sessionpageInjectionDeclarationSchema.optional(),
  reason: z.string().min(1).optional(),
});

const semverSchema = z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/);
const semverRangeSchema = z.string().min(1).refine((value) => semver.validRange(value) !== null, {
  message: 'Runtime compatibility ranges must be valid semver ranges',
});
const sessionRuntimeCompatibilitySchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('semver-supported-floor'),
    supportedFloor: semverSchema,
    unsupportedFrom: semverSchema.optional(),
    unsupportedHint: z.string().min(1).optional(),
    versionArgs: z.array(z.string().min(1)).min(1),
    runtime: z.enum(['harness', 'node']).optional(),
  }).strict(),
  z.object({
    kind: z.literal('semver-supported-ranges'),
    supportedRanges: z.array(semverRangeSchema).min(1),
    versionArgs: z.array(z.string().min(1)).min(1),
    runtime: z.enum(['harness', 'node']).optional(),
  }).strict(),
]);

const sessionCredentialLifecycleSchema = z.object({
  delivery: z.enum([
    'child-process-env',
    'process-config',
    'child-process-env+process-config',
    'credential-helper',
    'credential-proxy',
  ]),
  originalProcessRefresh: z.enum(['supported', 'unsupported']),
  recovery: z.enum(['reopen', 'none']),
  inferenceOwner: z.enum(['provider-process', 'app-server-process-thread', 'serve-process-descendants']),
  reopenEntry: z.literal('host-session-reload'),
  sourceChangeSession: z.enum(['preserve', 'replace', 'fork']),
}).strict();

const platformSurfaceInjectionSchema = z.object({
  credentialSinks: z.array(z.object({
    process: z.enum(['visibleClient', 'detachedInference', 'acpAdapter']),
    carrier: z.enum(['processEnv', 'settingsDocumentFile', 'providerConfigArgs', 'spawnEnvConfigDocument', 'acpSessionMeta']),
  }).strict()),
  tokenLifetime: z.enum(['visibleClient', 'detachedInference', 'acpSession', 'acpAdapterProcess']),
  tokenReuseProbe: z.enum(['none', 'liveInferenceProcess', 'heldRecord']),
  modelSlots: z.array(z.enum(['main', 'backgroundUtility'])),
  wired: z.boolean(),
}).strict();

const harnessPlatformSchema: z.ZodType<HarnessPlatform> = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('supported'),
    wireProtocol: z.enum(['anthropic-messages', 'openai-responses', 'openai-chat-completions', 'gemini-generate-content']),
    protocols: z.array(z.enum(['anthropic-messages', 'openai-responses', 'openai-chat-completions', 'gemini-generate-content'])).optional(),
    dialect: z.enum(MODEL_CONFIG_DIALECTS),
    injection: z.object({ tui: platformSurfaceInjectionSchema.optional(), cui: platformSurfaceInjectionSchema.optional() }).strict(),
  }).strict(),
  z.object({ kind: z.literal('unsupported'), reason: z.string().min(1) }).strict(),
]);

const sessionBundleDescriptorSchema: z.ZodType<SessionBundleDescriptor> = z.object({
  credentialLifecycle: z.object({
    'acp': sessionCredentialLifecycleSchema.optional(),
    'tui': sessionCredentialLifecycleSchema.optional(),
    'app-server': sessionCredentialLifecycleSchema.optional(),
  }).strict().optional(),
  acpConfigRoot: z.object({
    envVar: z.string().min(1),
    guguHomePath: z.array(z.string().min(1)).min(1),
  }).strict().optional(),
  surfaces: z
    .array(z.enum(['acp', 'tui', 'app-server']))
    .superRefine((surfaces, ctx) => {
      if (new Set(surfaces).size !== surfaces.length) {
        ctx.addIssue({ code: 'custom', message: 'Session bundle surfaces must be unique' });
      }
    }),
  sessionpage: z.object({
    'acp': sessionpageSessionIntegrationSchema.optional(),
    'tui': sessionpageSessionIntegrationSchema.optional(),
  }),
  runtimeCompatibility: z.object({
    'acp': z.union([sessionRuntimeCompatibilitySchema, z.array(sessionRuntimeCompatibilitySchema).min(1)]).optional(),
    'tui': z.union([sessionRuntimeCompatibilitySchema, z.array(sessionRuntimeCompatibilitySchema).min(1)]).optional(),
    'app-server': z.union([sessionRuntimeCompatibilitySchema, z.array(sessionRuntimeCompatibilitySchema).min(1)]).optional(),
  }).strict().optional(),
  units: z.object({
    mcp: surfaceScopedDeliverySchema([
      'plugin-manifest',
      'acp-session',
      'process-config',
      'workspace-config',
      'system-config-overlay',
      'config-file',
      'config-file-argv',
      'extension-event',
    ], { transports: z.array(z.enum(['stdio', 'http'])).optional() }),
    env: surfaceScopedDeliverySchema(['child-process']),
    model: surfaceScopedDeliverySchema([
      'session-config',
      'process-config',
      'argv',
      'config-file',
      'system-config-overlay',
    ]),
    autonomy: surfaceScopedDeliverySchema(['session-mode', 'process-config', 'argv', 'config-file']),
    promptBlocks: surfaceScopedDeliverySchema([
      'system-meta',
      'developer-instructions',
      'argv-append',
      'prompt-file-argv',
      'session-context',
      'process-config',
      'extension-event',
      'session-prompt-file',
      'hook-ephemeral',
    ]),
  }),
  extension: extensionDeliverySchema,
  /**
   * ⚠️ 这一段**必须**在 schema 里,不能只有 TS 类型。
   *
   * `z.object` 默认 strip 未知键,而 `plugins/framework.ts` 存的是 `parsed.data` 而不是作者
   * 写的原字面量 —— schema 里少一个键,那个字段就在运行时**静默消失**:tsc 不红、测试不红、
   * 源码里明明写着,`plugin.capabilities.sessionBundle.coexistence` 却恒为 `undefined`。
   * (这条是四个并行 worker 各自独立踩出来的,不是假想。)
   */
  coexistence: z.object({
    pause: deliverySchema(['protocol-cancel', 'interrupt-key', 'process-signal']),
    observability: deliverySchema(['stream-json', 'acp-update', 'event-stream', 'rpc-stream']),
    askUser: deliverySchema(['mcp-elicitation', 'native-tool', 'permission-ask']),
    introspection: deliverySchema(['config-scan', 'running-engine']),
    history: deliverySchema(['jsonl', 'sqlite', 'server']),
    cron: deliverySchema(['local', 'cloud']),
    todo: deliverySchema(['acp-plan', 'structured-event', 'markdown']),
    memory: deliverySchema(['agents-md', 'vendor-file']),
  }).partial().strict().optional(),
  /**
   * ⚠️ 同 `coexistence`:少了这一条,字段会被 zod **静默** strip 掉 —— 源码里明明写着,
   * `plugin.capabilities.sessionBundle.sessionTuiInterrupt` 却恒为 `undefined`,tsc 与测试全绿。
   */
  sessionTuiInterrupt: sessionTuiInterruptSchema.optional(),
  /** ⚠️ 同上:少了这一条,`sessionTuiQuestionAnswer` 会被 zod 静默剥掉,提问卡就永远只能「去终端答」。 */
  sessionTuiQuestionAnswer: sessionTuiQuestionAnswerSchema.optional(),
  /** ⚠️ 同上:少了这一条,`configRoot` 会被 zod 静默剥掉,独立 home 会**静默**退回用户那份。 */
  configRoot: agentConfigRootSchema.optional(),
  /** ⚠️ 同上:少了这一条,`nativeHome` 会被 zod 静默剥掉,读记录的宿主就找不到这一家的配置根。 */
  nativeHome: z.object({ envVar: z.string().min(1), userPath: z.string().min(1), evidence: z.string().min(1) }).strict().optional(),
  /** ⚠️ 同上:少了这一条,`skills` 会被 zod 静默剥掉,技能目录就只剩各处自己猜。 */
  skills: z.object({
    configRoot: z.array(z.string().min(1).refine((path) => !path.startsWith('/') && !path.split('/').includes('..'))).optional(),
    home: z.array(z.string().min(1).refine((path) => !path.startsWith('/') && !path.split('/').includes('..'))).optional(),
    project: z.array(z.string().min(1).refine((path) => !path.startsWith('/') && !path.split('/').includes('..'))),
    builtIn: z.array(z.string().min(1).refine((path) => !path.startsWith('/') && !path.split('/').includes('..'))).optional(),
    evidence: z.string().min(1),
  }).strict().optional(),
  /** ⚠️ 同上:少了这一条,`shellEnv` 会被 zod 静默剥掉,这一家的变量就到不了它的进程。 */
  shellEnv: z.object({
    passThrough: z.array(z.string().regex(/^[A-Z][A-Z0-9_]*$/)).optional(),
    denied: z.array(z.string().regex(/^[A-Z][A-Z0-9_]*$/)).optional(),
  }).strict().optional(),
  /** ⚠️ 同上:少了这一条,`platform` 会被 zod 静默剥掉(而它是必答字段)。 */
  customModel: z.object({
    modelOptional: z.literal(true).optional(),
    convertFrom: z.array(z.enum(['anthropic-messages', 'openai-responses', 'openai-chat-completions', 'gemini-generate-content'])).min(1).optional(),
    evidence: z.string().min(1),
  }).strict().optional(),
  platform: harnessPlatformSchema,
  /**
   * ⚠️ 同上:少了这一条,`mcpToggle` 会被 zod **静默剥掉** —— 而症状极具迷惑性:
   * descriptor 上明明声明了方言,`/mcp` 面板却把这家判成「咕咕还没有办法关」并置灰所有开关。
   * 也就是**一个正确的实现被自己的校验层否掉**,tsc 与单测全绿。
   * (2026-09-07 实撞:opencode 声明了 `config-content-enabled`,产品面板仍显示「还没有办法」。)
   */
  mcpToggle: z
    .object({
      dialect: z.enum(['config-content-enabled', 'config-arg-enabled', 'disallowed-tools']),
      configArgPrefix: z.string().optional(),
      // ⚠️ 同上:少了这一行,`granularity` 会被 zod **静默剥掉** —— 症状是
      //    claude 的面板渲染成 N 个开关,而用户关掉一台会连带关掉另外几台,且没有任何提示。
      granularity: z.enum(['per-server', 'all-or-none']).optional(),
    })
    .optional(),
  /** ⚠️ 同上:少了这一条,`selfUpdate` 会被 zod 静默剥掉,宿主读到 undefined,会话照旧自更新。 */
  selfUpdate: harnessSelfUpdateControlSchema.optional(),
  /** Same as above: not in the schema = stripped by zod, and the vendor keeps receiving data. */
  vendorDataOff: z.object({
    env: z.record(z.string().min(1), z.string()).refine((env) => Object.keys(env).length > 0, {
      message: 'vendorDataOff must name at least one variable',
    }),
    evidence: citedEvidenceSchema('vendor-data'),
  }).strict().optional(),
  projectConfigDisableEnv: z.string().min(1).optional(),
  /**
   * 必答项 —— ❌ **不给** `.optional()`：没有默认值就是这条规则的全部力气所在（#4834）。
   * ⚠️ 同上:漏进 schema 会被 zod 静默剥掉,于是内核读到 `undefined`、退回「有 configRoot
   *    就算托管」的隐式推导,而 tsc 与测试全绿 —— 那正是本票要根除的形状。
   */
  injectionMode: z.enum(['runtime', 'managed-config-root']),
}).superRefine((descriptor, ctx) => {
  // 两个声明不得互相矛盾。建在 schema 上而不是只放考卷里:每一家 definePlugin 的必经之路。
  const managed = descriptor.injectionMode === 'managed-config-root';
  if (managed !== Boolean(descriptor.configRoot)) {
    ctx.addIssue({
      code: 'custom',
      path: ['injectionMode'],
      message: managed
        ? "injectionMode='managed-config-root' 必须同时声明 configRoot —— 托管这一侧要说清托管的是哪一份配置根"
        : "injectionMode='runtime' 不得声明 configRoot —— 托管配置根只属于非运行时注入那一侧(见 product spec)",
    });
  }
  // 中断键的字节要写进 pty —— 没有终端腿就没有 pty,这条声明连去处都没有。
  // 建在 schema 上而不是只放考卷里:它是每一家 definePlugin 的必经之路,漏不掉。
  // 「有没有终端腿」只认 `declaresSessionTuiLeg` 这一处定义:app-server 那类家(codex)的 pty 挂在
  // `sessionpage['tui']` 上、surfaces 里没有独立的 'tui',直接看 surfaces 会把它判成没有 pty。
  if (descriptor.sessionTuiInterrupt && !declaresSessionTuiLeg(descriptor)) {
    ctx.addIssue({
      code: 'custom',
      path: ['sessionTuiInterrupt'],
      message: 'tui interrupt declared without a terminal leg: the bytes have nowhere to go',
    });
  }
  if (descriptor.sessionTuiQuestionAnswer && !declaresSessionTuiLeg(descriptor)) {
    ctx.addIssue({
      code: 'custom',
      path: ['sessionTuiQuestionAnswer'],
      message: 'tui question answer declared without a terminal leg: the keys have nowhere to go',
    });
  }
  for (const surface of Object.keys(descriptor.runtimeCompatibility ?? {})) {
    if (!descriptor.surfaces.includes(surface as HarnessSessionSurface)) {
      ctx.addIssue({
        code: 'custom',
        path: ['runtimeCompatibility', surface],
        message: `Runtime compatibility is declared for undeclared surface '${surface}'`,
      });
    }
  }
  const requiredSessionAcpRuntime = requiredExactRuntimeCompatibility(descriptor, 'acp');
  if (requiredSessionAcpRuntime) {
    const declaredSessionAcpRuntime = descriptor.runtimeCompatibility?.['acp'];
    if (!declaredSessionAcpRuntime || !matchesRuntimeCompatibility(declaredSessionAcpRuntime, requiredSessionAcpRuntime)) {
      ctx.addIssue({
        code: 'custom',
        path: ['runtimeCompatibility', 'acp'],
        message: `acp event-module adapters require a runtime floor of at least ${requiredSessionAcpRuntime.supportedFloor}`,
      });
    }
  }
});

export const sessionBundleCapability = definePluginCapability<ISessionBundleBehavior>()(
  'session-bundle',
  sessionBundleDescriptorSchema,
  undefined,
  {
    requiresBehavior: (descriptor) => descriptor.surfaces.length > 0,
  }
);
