import { isDeepStrictEqual } from 'node:util';
import { OPENCODE_PERMISSION_MODES } from './permission-modes';
import { harnessPlatform } from './platform';
import {
  openCodeFamilyModelConfig,
  OPENCODE_REASONING_VARIANTS,
  type OpenCodeFamilyModelSpec,
} from '../../helpers/opencode-family-model-config';
import {
  openCodeFamilyModePermissionConfig,
  type OpenCodeFamilyPermissionSpec,
  openCodeFamilyTextOnly,
} from '../../helpers/opencode-family-permission-config';
import { opencodeIs2x } from '../../helpers/opencode-family-catalog-probe';
import { parseOpenCodeFamilyConfig, type OpenCodeFamilyConfigSpec } from '../../helpers/opencode-family-session-config';
import {
  materializeOpenCodeFamilySession,
  type OpenCodeFamilySessionBrand,
} from '../../helpers/opencode-family-session-bundle';
import { resolveSessionCredentialLifecycle } from '@gugu/session-core/agents/plugins';
import type {
  CapabilityPackage,
  HarnessSessionSurface,
  SessionBundleDescriptor,
  SessionCapabilityBundle,
  SessionMaterialization,
  SessionMaterializationContext,
  SessionModelCapability,
} from '@gugu/session-core/agents/plugins';
import { OPENCODE_PLUGIN_CONTENT } from './plugin-file';
import { OPENCODE_STATUS_PLUGIN_FILES } from './status-plugin-file';

const OPENCODE_GUGU_PACKAGE_ID = 'gugu-product-opencode';
const OPENCODE_GUGU_PACKAGE_VERSION = '1.0.0';
export const OPENCODE_GUGU_EVENT_MODULE_PATH = '.opencode/plugins/gugu-notifications.js';
const OPENCODE_PLATFORM_PROVIDER_ID = 'gugu-platform';
const OPENCODE_PLATFORM_PROVIDER_NAME = 'Gugu 平台额度';
// OpenCode validates custom model entries against its current models.dev shape. The
// served GLM-5.2 catalog entry is context=1,000,000 and output=131,072; keep the
// output limit in the provider block instead of letting session/new reject the config.
const OPENCODE_PLATFORM_OUTPUT_LIMIT = 131_072;

export const OPENCODE_GUGU_CAPABILITY_PACKAGE: CapabilityPackage = {
  id: OPENCODE_GUGU_PACKAGE_ID,
  version: OPENCODE_GUGU_PACKAGE_VERSION,
  artifacts: [
    {
      path: OPENCODE_GUGU_EVENT_MODULE_PATH,
      content: OPENCODE_PLUGIN_CONTENT,
      mode: 0o644,
    },
  ],
};

export const opencodeSessionBundleDescriptor = {
  injectionMode: 'runtime',
  projectSettings: ['.opencode', 'opencode.json', 'opencode.jsonc'],
  platform: harnessPlatform,
  // ❌ `OPENCODE_CONFIG(_DIR)`:配置根归咕咕给(`configRootEnv`);`OPENCODE_SERVER_*` 只管 `opencode serve` / `web`,咕咕从不起这两个子命令。
  shellEnv: {
    passThrough: ['OPENCODE_MODEL'],
    denied: ['OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR', 'OPENCODE_SERVER_PASSWORD', 'OPENCODE_SERVER_USERNAME'],
  },
  /**
   * 关自更新(#6186)。不关时 TUI 启动即查新版,patch 级直接调用安装方式自升级(改全局安装),
   * 其余级别弹「有新版」提示。env 与 config `autoupdate:false` 同一道门,这里走 env。
   */
  selfUpdate: {
    kind: 'session-env',
    env: { OPENCODE_DISABLE_AUTOUPDATE: '1' },
    evidence:
      'anomalyco/opencode@2406400f0aeb packages/opencode/src/cli/upgrade.ts:10'
      + '「if (config.autoupdate === false || Flag.OPENCODE_DISABLE_AUTOUPDATE) return」;'
      + ' 1.18.25 发行二进制同一段。取证 2026-09-23',
  },
  credentialLifecycle: {
    'acp': {
      delivery: 'credential-proxy',
      recovery: 'reopen',
      inferenceOwner: 'serve-process-descendants',
      reopenEntry: 'host-session-reload',
      // ACP loads the native history, then applyInitialModel sets the recorded model from the selected channel.
      sourceChangeSession: 'preserve',
    },
    'tui': {
      delivery: 'credential-proxy',
      recovery: 'reopen',
      inferenceOwner: 'provider-process',
      reopenEntry: 'host-session-reload',
      sourceChangeSession: 'preserve',
    },
  },
  /**
   * 终端腿(`tui`)于 #4406 补上。它曾被 PR #3785 有意保持「未实测故不申明」并由
   * registry 的 fail-loud 守卫拒绝 —— 撤守卫的依据是下面这轮**真机实测**
   * (opencode-ai@1.18.23,d15,tmux pty,产品同款 `OPENCODE_CONFIG_CONTENT` 形状 +
   * 逐字的 gugu-notifications.js 工件,取证 2026-08-28):
   *  · 配置通道:TUI 读 `OPENCODE_CONFIG_CONTENT` —— 假端点收到 `Bearer <配置里的 key>`、
   *    `model: <配置里的模型>`;**负对照**:不设该 env 再跑,假端点零请求(TUI 落回自家
   *    OpenCode Zen 默认)⇒ 因果成立,不是碰巧。
   *  · 首条消息:`--prompt <text>` 随启动自动提交(请求体里逐字出现探针串)。
   *  · promptBlocks:config `instructions` 指向的文件内容进了 system 载荷(魔法串命中)。
   *  · 续跑:`--session ses_…` 带回完整历史(与 prompt.buildCommand 里既有的
   *    `sessionIdOnResumeOnly + validateSessionId('ses') + --continue` 谱一致)。
   *  ⚠️ 1.18.23 校验自定义模型条目**必须带 `limit.context`**,缺了整个配置被拒、会话起不来
   *    (报「Missing key provider.….limit.context」)—— `opencode-family-model-config.ts` 只在
   *    contextWindow > 0 时写它,平台目录若缺窗口值,这条腿会 fail loud,不会静默。
   */
  surfaces: ['acp', 'tui'],
  sessionpage: {
    'acp': {
      identity: 'addressable',
      messageTransport: 'router',
      // 注入时机升档(spec session-injection):忙时第二条**标准** `session/prompt` 3/3 同轮可见
      // (随机暗号在首条 `stopReason=end_turn` 前由 assistant chunk 复述,两个 RPC 响应在轮末
      // 数 ms 内到齐),idle 阳控 3/3。声明一落,内核的 steer 下水道即按 next-tool-call 直发,
      // 零内核 diff —— 此前它被挡成 idle-only 的唯一原因是机器的 PromptQueued 转换。
      // ⚠️ 读数属被测版本/模型路由;亚秒级临近轮末的竞态无读数,❌ 不外推。
      injection: {
        timing: 'next-tool-call',
        evidence: 'anomalyco/opencode@a3647eb025c7(v1.18.16)实测 2026-08-30:忙时第二条 session/prompt 3/3 同轮 + idle 阳控 3/3'
          + '(模型 opencode/mimo-v2.5-free)',
      },
    },
    'tui': {
      identity: 'addressable',
      messageTransport: 'local-session',
      // Gugu's messages go in through the gugu-status plugin's own `session.prompt`, not typed into the TUI, so a
      // person's half-typed line is never touched (#5588). Measured 2026-12-14 on mac1, OpenCode 2.5.1 in a tmux TUI:
      // a message submitted while `half typed draft XYZ` sat unsent in the input box was answered and the draft stayed
      // as it was; a busy session answered the submit in 5 ms and took the message at its next step (19 s later).
      nativeInput: {
        channel: 'harness-extension',
        evidence: 'anomalyco/opencode@d98c6c183c72 packages/plugin/src/promise/adapter.ts:711 (session.prompt), packages/protocol/src/groups/session.ts:383-402',
      },
      // A steered prompt goes into the running work at its next step (OpenCode promotes steers at each step boundary).
      // Measured on the busy session above: submitted while `sleep` ran, taken when the tool finished, same turn.
      injection: {
        timing: 'next-tool-call',
        evidence: 'anomalyco/opencode@d98c6c183c72 packages/core/src/session/inbox.ts:66-71 (steer promoted at a step boundary mid-work)',
      },
    },
  },
  runtimeCompatibility: {
    'acp': { kind: 'semver-supported-floor', supportedFloor: '1.18.0', versionArgs: ['--version'] },
    // Its native input is the 2.x plugin API (`setup` with `ctx.session.prompt`); 1.x has no way in but typed keys.
    'tui': { kind: 'semver-supported-floor', supportedFloor: '2.0.0', versionArgs: ['--version'] },
  },
  /**
   * spec `mcp-session-toggle` —— 这家怎么在会话级关掉一台 MCP server。
   *
   * `config-content-enabled`:在 `OPENCODE_CONFIG_CONTENT` 里逐台写 `enabled: false`。
   * 实测(2026-09-06,mac1,临时 HOME + 裸 ACP 客户端,判据是探针 server **自己的**
   * 调用账本且只看 `initialize` / `tools/list` —— 这两样是 harness 发的,与模型想不想用无关):
   *  · 磁盘配置里 `enabled: true` 原样不动,只在这份进程配置里写 `false` ⇒ 账本**全空**;
   *  · 去掉这一行再跑同一条会话 ⇒ 账本立刻出现 `initialize` + `tools/list`(阳控)。
   * ⇒ opencode 把 `OPENCODE_CONFIG_CONTENT` 与磁盘配置**合并**,而这里写的 `false` 赢。
   *   这正是零全局残留要的形状:用户自己的配置文件一个字节不动。
   */
  mcpToggle: { dialect: 'config-content-enabled' },
  units: {
    mcp: { kind: 'native', channel: 'process-config' },
    env: { kind: 'native', channel: 'child-process' },
    model: { kind: 'native', channel: 'process-config' },
    // 自治级别 —— 和 mcp/model/promptBlocks 同一条通道（`OPENCODE_CONFIG_CONTENT` 里的
    // `permission` 块），会话级、零持久化。形状与那个 fail-open 坑见
    // `helpers/opencode-family-permission-config.ts`。
    autonomy: { kind: 'native', channel: 'process-config' },
    promptBlocks: { kind: 'native', channel: 'process-config' },
  },
  extension: {
    kind: 'event-module',
    format: 'opencode',
    scope: 'workspace',
    carries: { mcp: 'none', skills: 'none', systemPrompt: 'none', hooks: 'module' },
  },
  /**
   * TUI 腿的中断键 —— **Esc 连按两下**。第一下只把状态条改成「esc again to interrupt」,
   * 计数 5 秒后清零;第二下才 `session.abort`。与 copilot 同形(那边也是 Esc×2)。
   *
   * 出处(anomalyco/opencode@ef2880f379129aa048be9e9353e30aa168d42c17,即 v1.18.23 tag):
   *  · `packages/tui/src/config/keybind.ts:97` —— `session_interrupt: keybind("escape", …)`;
   *  · `packages/tui/src/component/prompt/index.tsx:408-419` —— 计数 +1、`setTimeout 5000` 清零、
   *    `>= 2` 才 `sdk.client.session.abort({ sessionID })`。
   * 真机对照(1.18.23,2026-08-28):单发 Esc 后本轮持续在飞(慢端点拖 25s,状态条一直挂着
   * 提示);双发(间隔 1s)后界面立即复位、event module 的 idle 通知同秒到达。
   * ⚠️ 已知边界:abort 取消的是**会话轮**,底层到模型端点的 HTTP 连接不一定同步撕断
   *    (实测 socket 活过了整个慢窗口)—— 「停下」以 TUI/事件面为准,别拿网络层读数判它。
   * `intervalMs: 120` 是工程取值(与 copilot 同):远小于 5s 窗口,又不至于被终端并成一次按键。
   */
  sessionTuiInterrupt: {
    sequence: '\u001b',
    presses: 2,
    intervalMs: 120,
    evidence:
      'anomalyco/opencode@ef2880f379129aa048be9e9353e30aa168d42c17 '
      + 'packages/tui/src/config/keybind.ts:97 session_interrupt=escape;'
      + 'packages/tui/src/component/prompt/index.tsx:408-419 连按计数、5s 清零、>=2 才 '
      + 'session.abort。真机 1.18.23(2026-08-28):单发不停、双发立即复位且 idle 事件同秒上报',
  },
  /**
   * 终端腿的 `question` 选择器能从咕咕的提问卡回答(#7035):Esc = 拒绝这道题(工具结果「dismissed」,本轮结束),
   * 再把回答当消息发过去。
   */
  sessionTuiQuestionAnswer: {
    cancel: '\u001b',
    settleMs: 20,
    maxWaitMs: 2000,
    evidence:
      'anomalyco/opencode@388406238bd5 packages/tui/src/routes/session/question.tsx:253 keybind escape「Reject question」→ :57 reject();'
      + ' Esc 后再发消息 agent 照答:实测 1.18.28,6/6;取证 2026-10-09',
  },
  coexistence: {
    // 一条由 ACP 腿(surfaces 含 'acp',provider.acp 的 buildSpawn `opencode acp`
    // + connectStdioAcp)提供。双腿家的 pause 记 ACP 腿更强的 protocol-cancel,TUI 腿的
    // 中断键单独记在上面的 `sessionTuiInterrupt`(判据见 core 的 tuiInterruptSurfaceRequirement):
    //  · cancel:SessionMachine 的 'cancelling' 相 → cell.ts 打 agent.cancel({sessionId}),
    //    进程留着、会话还在,是**暂停**不是停止。
    pause: { kind: 'native', channel: 'protocol-cancel' },
    // ⚠️ `todo` 曾按「surfaces 含 acp ⇒ 收得到结构化 plan」声明过,已撤 —— 那是横切外推。
    // #3889 横向发现②原文:「opencode / goose / letta 的 ACP 桥**不发 plan**;grok / mistral /
    // hermes 发 —— 3:3,是实现差异不是协议限制」。咕咕这一侧接得住(decode.ts 能解 kind:'plan'),
    // 断的是 opencode 自己那端不发。
    // ❌ 措辞注意:厂商侧**有** todo(证据串「todo事件」),不许改写成 `none` 去替厂商下结论;
    //    整条落回基类 = 咕咕经这条腿收不到结构化 plan。
    // 下面两条逐条核过,❌ 不是照「surfaces 含 acp」推的。关键事实:opencode 的 ACP 腿连的是
    // **厂商自己的** ACP server —— index.ts:104-108 的 buildSpawn 就是 `<cli> acp` + connectStdioAcp,
    // 中间**没有咕咕自建的桥**,咕咕不改写它的任何一条报文。codex 那种「桥只 respond/notify、
    // 从不发带 id 的客户端请求」的截断,在这条腿上结构性地不存在。
    // 咕咕这一侧是通用装配、不分家:connectStdioAcp → session-manager.ts:214 的 buildAgentClient。
    //  · session/update 经 agent-ports/agent-client.ts:53 → session-manager.ts:612 →
    //    session/cell.ts:182 的 push,machine/machine.ts:410 的 projectSessionState 产出
    //    isGenerating(:414/:423)与 canCancel(:425)。真机佐证:本目录
    //    __snapshots__/acp-fixture.test.ts.snap 里 config.availableCommands 是满的,而该字段只由
    //    `available_commands_update` 这条 session/update 写入(session-core acp/reducer/reducer.ts:511),
    //    tooling/fixtures/acp/drive-parser.ts 只补 config_option_update —— 只能是 opencode 自己发的通知。
    // ⚠️ 只取 acp-update 一个 channel:终端腿的状态插件(status-plugin-file.ts)是第二条通道,
    //    但一维只能记一个,ACP 腿这条更全,取它。
    observability: { kind: 'native', channel: 'acp-update' },
    //  · session/request_permission 经 agent-client.ts:57 → session-manager.ts:641 → cell.ts:318
    //    落进 pendingPermissions → session-chat-ui/src/state/chat-state.ts:364 摆到界面 →
    //    cell.ts:299 由人点选回填,是带 options 的往返、❌ 不是单向通知。
    //    ⚠️ 证据分级:与 claude 不同,本目录没有可用的真机 transcript
    //    (__snapshots__ 那份是 #2804 并入时留下的孤儿快照,那一跑 agent 一句都没答上来),
    //    所以判「通」的依据是**咕咕侧从客户端半边到界面回填没有任何截断点**,不是逐字录到过这次往返。
    // ❌ 不是澄清型的 mcp-elicitation / native-tool:咕咕没有那条路。
    askUser: { kind: 'native', channel: 'permission-ask' },
    // opencodeMcpAdapter()(impl/opencode/index.ts 的 provider.mcp)的 readServers 扫
    // ~/.config/opencode/opencode.json 的 `mcp` 键(外加只读的旧路径 ~/.opencode/config.json),
    // 报出的是**用户自己写的**那些 server —— 不启引擎、纯读配置。
    introspection: { kind: 'native', channel: 'config-scan' },
    // 记忆文件读得到:`impl/opencode/index.ts` 的 capabilities.memory 登记了两条 AGENTS.md 入口
    // (出处见那一段),宿主经 AgentPluginHost.readMemoryFiles(plugin-host.ts:270)按登记逐条读回。
    // 那条路读的是磁盘、不需要会话,与这条 ACP 腿无关。
    // ⚠️ channel 必须与 capabilities.memory 登记的通道同名。
    memory: { kind: 'native', channel: 'agents-md' },
    // ⚠️ 别把 units.mcp('process-config' = 把咕咕的 server 塞进 OPENCODE_CONFIG_CONTENT)
    //    当成 introspection:那是**推**进去,读的是咕咕自己注的。
    // 其余三维(todo / history / cron)落回基类:hooks 走 createFileDropPlugin,
    // 只写/删/探咕咕自己那一个 event module,从不枚举用户自己的 plugin;
    // 历史读回只接了 claude-code 与 codex(transcriptInventory.ts)。
  },
} satisfies SessionBundleDescriptor;

/** Static capability shared by OpenCode ACP/TUI and its family materializer. */
export function opencodeCredentialLifecycle(surface: HarnessSessionSurface) {
  const lifecycle = resolveSessionCredentialLifecycle(opencodeSessionBundleDescriptor, surface);
  if (!lifecycle) throw new Error(`OpenCode credential lifecycle is undeclared for surface '${surface}'`);
  return lifecycle;
}

/**
 * 这一家在 opencode 系共用件里的身份。报错串与目录名与重构前**逐字相同** ——
 * 那些串是用户会看见的、也是测试钉住的。
 */
const OPENCODE_FAMILY_CONFIG_SPEC: OpenCodeFamilyConfigSpec = {
  displayName: 'OpenCode',
  configEnvKey: 'OPENCODE_CONFIG_CONTENT',
  runHomeSlug: 'opencode-capability-runs',
};

/**
 * ⚠️ 这段形状与 MiMo-Code 那一家**必须逐字相同**（它是本家的 fork，配置 schema 一致），
 * 所以实现搬去了 `helpers/opencode-family-model-config.ts` 由两家共用。
 * 各写一份的话，漂移的那家会**静默走默认模型**（opencode 系对读不懂的键不报错），
 * 再被网关按单模型白名单拒掉 —— 症状离病根隔两层。❌ 别把它抄回来。
 */
export const OPENCODE_FAMILY_MODEL_SPEC: OpenCodeFamilyModelSpec = {
  displayName: 'OpenCode',
  dialect: 'opencode-config-content',
  platformProviderId: OPENCODE_PLATFORM_PROVIDER_ID,
  platformProviderName: OPENCODE_PLATFORM_PROVIDER_NAME,
  outputLimit: OPENCODE_PLATFORM_OUTPUT_LIMIT,
  reasoningVariants: OPENCODE_REASONING_VARIANTS,
};

function modelConfig(model: SessionModelCapability | null): Record<string, unknown> {
  return openCodeFamilyModelConfig(OPENCODE_FAMILY_MODEL_SPEC, model);
}

/**
 * `toolKeys` 从 opencode `packages/core/src/v1/config/permission.ts` 逐字转录
 * （2026-08-25 核对 opencode-ai@1.18.23）。MiMo 的那份**不一样**，别互相抄。
 */
const OPENCODE_FAMILY_PERMISSION_SPEC: OpenCodeFamilyPermissionSpec & { subagentKey: string } = {
  displayName: 'OpenCode',
  toolKeys: [
    'read', 'edit', 'glob', 'grep', 'list', 'bash', 'task',
    'external_directory', 'todowrite', 'question', 'webfetch', 'websearch',
    'lsp', 'doom_loop', 'skill',
  ],
  approvalGatedKeys: ['edit', 'bash', 'webfetch', 'websearch', 'external_directory', 'doom_loop'],
  subagentKey: 'task',
};
export const OPENCODE_TEXT_ONLY = openCodeFamilyTextOnly('OPENCODE_CONFIG_CONTENT', OPENCODE_FAMILY_PERMISSION_SPEC);

/**
 * @@@opencode-1x-subagent-approval - OpenCode 1.x drops a subagent's permission request over ACP: it looks the child
 * session up, does not find it, and returns. The subagent waits for good and the turn never ends (measured 1.19.6: a
 * command in `general` or `explore`, and `general` reading a `.env`). So what would ask is denied in both, and
 * `general` says so, for the model to do that step itself, where approval works. 2.x sends the request (2.4.3).
 */
const OPENCODE_1X_SUBAGENTS = (() => {
  const denied = Object.fromEntries(OPENCODE_FAMILY_PERMISSION_SPEC.approvalGatedKeys.map((key) => [key, 'deny']));
  return {
    general: {
      description: 'General-purpose agent for researching complex questions and executing multi-step tasks. Use this agent to '
        + 'execute multiple units of work in parallel. Here it cannot run commands, open web pages, read .env files or leave '
        + 'the project folder, because OpenCode 1.x does not pass on approval requests from subagents. Do those steps '
        + 'yourself, and tell the user that OpenCode 2.x lets subagents ask for approval.',
      permission: { ...denied, read: { '*.env': 'deny', '*.env.*': 'deny', '*.env.example': 'allow' } },
    },
    explore: { permission: denied },
  };
})();

// Inspect the exact config passed at spawn, not the version now installed. An ACP mode
// switch changes the primary agent but cannot replace the 1.x subagent rules above.
export function opencodePermissionReloadTarget(env: Readonly<Record<string, string>>) {
  const spec = OPENCODE_FAMILY_CONFIG_SPEC;
  const { agent } = parseOpenCodeFamilyConfig(spec, env[spec.configEnvKey]);
  if (!agent || typeof agent !== 'object') return undefined;
  const { general, explore } = agent as Record<string, unknown>;
  return isDeepStrictEqual({ general, explore }, OPENCODE_1X_SUBAGENTS)
    ? OPENCODE_PERMISSION_MODES['full-access'].id : undefined;
}

function permissionConfig(
  autonomy: SessionCapabilityBundle['autonomy'],
  _mcpServers: SessionCapabilityBundle['mcpServers'],
  surface: HarnessSessionSurface,
  harnessVersion: string | null | undefined,
): Record<string, unknown> {
  if (autonomy?.permissionMode === 'own') return {};
  const config = openCodeFamilyModePermissionConfig(OPENCODE_FAMILY_PERMISSION_SPEC, autonomy, surface);
  if (surface === 'acp' && autonomy && autonomy.permissionMode !== 'full-access' && !opencodeIs2x(harnessVersion)) {
    return { ...config, agent: { ...config.agent as Record<string, unknown>, ...OPENCODE_1X_SUBAGENTS } };
  }
  // A terminal still carrying a pre-migration plan starts on its native plan agent.
  return autonomy?.permissionMode === 'plan' && surface === 'tui' ? { ...config, default_agent: 'plan' } : config;
}

const OPENCODE_SESSION_BRAND: OpenCodeFamilySessionBrand = {
  adapterId: 'opencode',
  configSpec: OPENCODE_FAMILY_CONFIG_SPEC,
  surfaces: opencodeSessionBundleDescriptor.surfaces,
  credentialLifecycle: opencodeCredentialLifecycle,
  modelConfig,
  permissionConfig,
  eventModulePath: OPENCODE_GUGU_EVENT_MODULE_PATH,
  eventModuleContent: OPENCODE_PLUGIN_CONTENT,
  statusPluginFiles: OPENCODE_STATUS_PLUGIN_FILES,
  eventModuleRetiredReason:
    'OpenCode treats any workspace .opencode/plugins/*.js as a plugin origin and cold-installs '
    + '@opencode-ai/plugin before answering ACP initialize, so it is retired rather than materialized (#4895). '
    + 'The terminal leg reports through the status plugin its config names.',
};

export function materializeOpencodeSessionBundle(
  ctx: SessionMaterializationContext,
  bundle: SessionCapabilityBundle
): SessionMaterialization {
  return materializeOpenCodeFamilySession(OPENCODE_SESSION_BRAND, ctx, bundle);
}
