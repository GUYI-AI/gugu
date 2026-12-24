import {
  definePlugin,
  registerPluginBehavior,
  type AgentCommand,
  type CommandContext,
  type SessionBundleDescriptor,
} from '@gugu/session-core/agents/plugins';
import { ANTIGRAVITY_AUTH_CONNECTIONS } from '../../connection-capabilities';
import { buildStandardCommand, miseDependency } from '@gugu/session-core/agents/plugins/helpers';
import { resolveSessionPermissionMode } from '@gugu/session-core/acp';
import { createNativeAcpBehavior } from '../../helpers/acp-stdio';
import { ANTIGRAVITY_PERMISSION_MODES } from './permission-modes';
import { discoverAntigravitySkills } from './skills';
import { forkAntigravityCliSession } from './fork';
import { readAntigravityRules } from './rules';
import { antigravityFailureFromAgentMessage, antigravityFailureFromStderrLine } from './turn-failure';
import { withLoggedTurnFailures } from './executor-log';
import { ANTIGRAVITY_CLI_LOGIN_METHOD_ID, antigravityCliAuthStatus } from './auth';
import { antigravityMcpAdapter } from './mcp';
import { antigravitySubscriptionBehavior } from './subscription';
import { buildAntigravityHookConfig } from './hooks';
import { icon } from './icon';
import { buildAntigravityAcpSpawn } from './acp-routing';
import { preApproveGuguTool } from './pre-approve';
import { withProxiedMcpIdentity } from './proxied-tool';
import { bindAgyTierObservation } from './acp-tier';
import {
  ANTIGRAVITY_GATEWAY_AUTH,
  withGatewayAuthentication,
} from './api-key-connection';
import {
  ANTIGRAVITY_ACP_GUGU_SERVER,
  ANTIGRAVITY_CLI_VERSION,
  ANTIGRAVITY_LAUNCH_SCRIPT,
  ANTIGRAVITY_SESSION_TUI_ENABLED,
  antigravitySessionBundleDescriptor,
  materializeAntigravitySessionBundle,
} from './session-bundle';

const sessionBundle = antigravitySessionBundleDescriptor satisfies SessionBundleDescriptor;

/**
 * `agy` 跑两条腿(聊天面板 `agy acp`、终端 `agy`)。
 *
 * 分发:Google 官方 install.sh 用的同一份按平台版本清单
 * (`/tmp/agy-acp-probe/agy-install.sh`:`$DOWNLOAD_BASE_URL/manifests/$platform.json` → `{version,url,sha512}`),
 * 平台键八格照抄 install.sh 的判定(`<os>_<arch>`,Linux 上 musl 另成 `_musl` 一格)。
 * 2026-09-24 读 darwin_arm64 / windows_amd64 两格:1.2.10,前者 tar.gz(包内单独一个 `antigravity`),
 * 后者裸 `.exe`。
 *
 * ⚠️ 装进来的启动器叫 `agy`,❌ 不叫 `antigravity`:后者会在 PATH 上顶掉 Antigravity IDE 的
 * `antigravity` 命令(「在 Antigravity IDE 中打开」靠它判 IDE,`openInApps.ts`)。
 * 用户自己用 install.sh 装在 `~/.local/bin/agy` 的那一份,按二进制名 `agy` 照常被认出来。
 */
const ANTIGRAVITY_DEPENDENCY = miseDependency({
  id: 'agy',
  backend: 'vendor-manifest',
  manifest: 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/{platform}.json',
  platforms: {
    'darwin-arm64': 'darwin_arm64',
    'darwin-x64': 'darwin_amd64',
    'linux-x64': 'linux_amd64',
    'linux-arm64': 'linux_arm64',
    'linux-x64-musl': 'linux_amd64_musl',
    'linux-arm64-musl': 'linux_arm64_musl',
    'win32-x64': 'windows_amd64',
    'win32-arm64': 'windows_arm64',
  },
  archiveExecutable: 'antigravity',
  installDocs: 'https://antigravity.google/docs/cli/install',
});

/**
 * 登录终端跑的命令 —— **同一个启动器**起 `agy acp --login`(理由见 ./auth.ts 的 `ANTIGRAVITY_CLI_LOGIN_METHOD_ID`)。与 `buildAntigravityCommand` 同一层包法:HOME 只换在
 * `agy` 这一个进程上,登录写进的就是终端会话会读的托管根,钥匙串经影子 home 的软链落进用户的登录钥匙串。
 */
function buildAntigravityCliLoginCommand(ctx: { cli: string; env?: Record<string, string> }): { command: string; args: string[] } {
  const root = ctx.env?.GEMINI_HOME?.trim();
  if (!root) throw new Error('Antigravity login requires the selected account’s GEMINI_HOME');
  const args = ['acp', '--login', '--gemini-dir', root];
  return process.platform === 'win32' ? { command: ctx.cli, args }
    : { command: '/bin/sh', args: ['-c', ANTIGRAVITY_LAUNCH_SCRIPT, ctx.cli, ...args] };
}

/**
 * 终端腿的命令 —— 包一层启动器再起 `agy`(`/bin/sh -c <ANTIGRAVITY_LAUNCH_SCRIPT> <agy> <参数…>`)。
 *
 * 启动器只做一件事:把 `HOME` 换成咕咕托管那份 `.gemini` 的父目录(影子 home),且只换在 `agy` 这一个
 * 进程上 —— `agy` 只认 `HOME` 找配置根,而外层 shell 若拿到影子 HOME 会读到影子 home 的 `.zshenv` 又换回去。
 * 理由逐条见 session-bundle 的 `ANTIGRAVITY_LAUNCH_SCRIPT` 抬头。
 *
 * 各旗标的出处(`agy --help`,1.2.9 本机逐字;官方 https://antigravity.google/docs/cli/reference 与各子页):
 *  · 首句 `-i <正文>`(`--prompt-interactive`「Run an initial prompt interactively and continue the session」)。
 *  · 续跑 `--conversation <id>`(「Resume a previous conversation by ID」,docs/cli/commands/resume)。id 由
 *    `agy` 自己分配,咕咕从 `PreInvocation` 钩子的 `conversationId` 记下(./hooks.ts);没有原生 id 就不算续跑
 *    (`resolve-agent-session-command.ts` 的名单)。❌ 不用 `-c`:按 cwd 找「最近一条」,会续到别的会话上。
 *  · 权限三档由同一张档位表(`ANTIGRAVITY_PERMISSION_MODES`)落成 argv:
 *      full-access → `--dangerously-skip-permissions`(「Auto-approve all tool permission requests without prompting」,
 *                    实测默认档会弹的 `Run this command?` 不再出现、命令直接执行);
 *      edit        → `--mode accept-edits`(docs/cli/modes.md「Automatically approves file edits and creations」,
 *                    shell 命令仍按权限规则问 —— 与聊天面板腿 `accept-edits` 同义);
 *      read-only   → **终端腿没有**(档位表里只给 `legs: ['acp']`,界面不摆)。agy 1.4.0 `--mode` 只认
 *                    accept-edits / auto / plan,`--mode default` 只打一行 warning 照常起,落到用户自己存的档;
 *                    shell 另由 `toolPermission` 管(docs/cli/modes.md)。走到这里就是调用方绕过了界面 ⇒ 抛。
 *    ❌ 不摆 plan:`--mode plan` 在 CLI 上存在,但档位表是两条腿共用的,聊天面板腿自报的三档里没有 plan,
 *    摆出来就是那条腿上一个选了也不生效的档。
 *  · 模型 `--model <id>`:只收它自己目录里的 id(`agy models`,API key 模式实测 11 条,与聊天面板腿的目录同形)。
 *
 * ⚠️ Windows 上这条腿不开(`ANTIGRAVITY_SESSION_TUI_ENABLED`),走到这里就是调用方绕过了 surface 闸 ⇒ 抛。
 */
function buildAntigravityCommand(ctx: CommandContext): AgentCommand {
  if (!ANTIGRAVITY_SESSION_TUI_ENABLED) {
    throw new Error('Antigravity terminal sessions are not available on Windows; use the chat UI leg');
  }
  if (ctx.isResuming && !ctx.providerSessionId) {
    // 缺原生 id 的续跑在宿主那边已经被压成新起(名单),走到这里 = 别的调用方没过那道闸 —— 响亮失败,
    // ❌ 发一个没有值的 `--conversation`。
    throw new Error('Antigravity resume needs the native conversation id reported by agy');
  }
  if (resolveSessionPermissionMode(ctx) === 'read-only') {
    throw new Error('Antigravity CLI has no read-only mode on the terminal leg; use the chat UI leg');
  }
  const agy = buildStandardCommand(ctx, {
    autoApproveFlag: '--dangerously-skip-permissions',
    editFlag: '--mode accept-edits',
    initialPromptFlag: '-i',
    resumeFlag: '--conversation',
    cliSessionIdFlag: '--conversation',
    cliSessionIdOnResumeOnly: true,
    modelFlag: '--model',
    effortChoice: { flag: '--effort', levels: ['none', 'low', 'medium', 'high', 'xhigh', 'max'] },
  });
  return { ...agy, command: '/bin/sh', args: ['-c', ANTIGRAVITY_LAUNCH_SCRIPT, agy.command, ...agy.args] };
}

/**
 * Google Antigravity —— 一个程序 `agy`、两条腿:聊天面板腿 `agy acp --stdio`,终端腿在 pty 里跑 `agy`
 * (Windows 上不开,理由见 session-bundle 的 `ANTIGRAVITY_SESSION_TUI_ENABLED`)。
 * 两条腿共用咕咕托管的一份 `.gemini`:`agy acp` 经 `--gemini-dir`,终端 `agy` 经启动器换的 `HOME`。
 *
 * 能力声明的读数底座见 `./session-bundle.ts` 抬头。
 */
const plugin = definePlugin(
  {
    id: 'antigravity',
    name: 'Antigravity',
    publisher: 'Google',
    description:
      'Google Antigravity: agy for chat and terminal sessions.',
    websiteUrl: 'https://antigravity.google/docs/cli/acp',
  },
  {
    sessionBundle,
    // API Key 连接:agy 的「自定义 AI API 网关」,按进程选、不写托管根的 settings.json(见 ./api-key-connection.ts)。
    // 「订阅」页(product spec):套餐读 `agy` 的 ACP 握手，用量读交互式 agy 交给 statusLine 的那份 JSON(见 ./status-line-quota.ts)。
    subscription: { kind: 'supported', usageRefresh: 'on-open' },
    vendorAccount: {
      kind: 'not-required',
      evidence:
        'agy 1.5.25, fresh profile with no Google sign-in (catalog probe: auth-required): a new agent on a custom API-key model ran a full turn through the gateway auth, the requests reached a local fake genai endpoint (2026-12-06, juma3)',
    },
    /** `agy acp --stdio`(./acp-routing.ts)。 */
    acp: {
      kind: 'supported',
      // 冷启动实测(2026-09-24,MBP,负载 65):装好后头一次 `initialize` 20.7s,之后 2.4s。
      // 400MB 的 par + 本地内核头一次被系统读进来、过一遍扫描;没有自解压缓存可预热。
      // 启动只等事实、不设墙钟(#6183),这里只亮「首次较慢」让等待看得见。
      startup: { noticeKey: 'chat.antigravityPreparing' },
      // agy reports a separate thought_level option (id: thought_level). Its catalog supplies both the levels and
      // current/default value; set_config_option reads them back. Keep the provider-owned id in the live catalog.
      liveSettings: {
        // Mid-turn, measured by effect (#4846 matrix, agy 1.5.25 in gateway mode, 2026-12-06): a model or mode set while
        // a turn runs is acked at once, but the turn keeps the old one and the next turn takes it.
        model: {
          channel: 'acp-config-option',
          ack: 'ack-read-back',
          reloadRequired: false,
          recovery: 'none',
        },
        permission: {
          channel: 'acp-config-option',
          ack: 'ack-read-back',
          reloadRequired: false,
          recovery: 'none',
          allowStartupDowngrade: true,
        },
        effort: {
          channel: 'acp-config-option',
          // The depth option's id. A signed-in agy 1.5.25 reports it on `session/new` as
          // `{id:'thought_level', category:'thought_level', options: low|medium|high|xhigh}` (juma3, 2026-12-06).
          configId: 'thought_level',
          ack: 'ack-read-back',
          // Mid-turn, measured on a signed-in agy 1.5.25 (juma3, 2026-12-07; per-generation model in its conversation db):
          // the running turn keeps its level, the next turn takes the new one.
          reloadRequired: false,
          recovery: 'none',
        },
      },
    },
    /** 三档由 `session/new` 的 `mode` 配置项自报,运行期经 `session/set_config_option` 下发 —— 读数与映射见 `ANTIGRAVITY_PERMISSION_MODES`。 */
    autoApprove: {
      kind: 'supported',
      modesExhaustive: true,
      modes: ANTIGRAVITY_PERMISSION_MODES,
    },
    /**
     * 怎么登 —— `agy acp --login` 登录到所选账号的配置根(./auth.ts)。只摆 Google 账号:它的「Use a Google Cloud
     * project」与 API key 模式是它自己的兼容性,状态照实读(API key 模式判为已登录),❌ 不为它们造入口。
     */
    auth: {
      kind: 'supported',
      connections: ANTIGRAVITY_AUTH_CONNECTIONS,
      methods: [
        {
          kind: 'cli-login',
          id: ANTIGRAVITY_CLI_LOGIN_METHOD_ID,
          name: 'Google 账号',
          args: ['acp', '--login'],
          headlessArgs: ['acp', '--login'],
          description: 'Signs in to the selected Antigravity account.',
        },
      ],
    },
    hostDependency: ANTIGRAVITY_DEPENDENCY,
    /**
     * MCP —— 用户级 `~/.gemini/config/mcp_config.json` 的 `mcpServers` 键,两条腿共用同一份。形状不是 canonical(HTTP 用 `serverUrl`、启用状态是反的
     * `disabled`),所以走本目录的 `antigravityMcpAdapter()` —— 逐条出处与实测见 `./mcp.ts`。
     */
    mcp: {
      kind: 'supported',
      scope: 'global',
      supportedTransports: ['stdio', 'http'],
      /**
       * `inherit`:两条腿都**自己**读托管根里那份 `config/mcp_config.json`(用户的条目在里面),会话包只带咕咕那几台。
       * 复述 = 把用户的 stdio 条目连同它的 env 再写一遍进同一份文件,纯亏损。
       */
      sessionUserServers: 'inherit',
      /**
       * 两条腿是两个程序,工具进模型的方式不同 ⇒ 按腿声明。
       *  · 终端腿(`agy`):MCP 工具**不**逐个上工具表。模型请求里只有一个通用的 `call_mcp_tool`,
       *    系统提示按 `# <serverName>\nEager:\n<toolName>\nLazy:\n<toolName>` 列出各 server 的工具,并写明
       *    「For lazily-loaded tools, read the corresponding schema file … then call the tool using the
       *    `call_mcp_tool` tool」(实测咕咕那台落在 Lazy)。调法 = `call_mcp_tool {ServerName, ToolName, Arguments}`,
       *    ToolName 是**裸**名 ⇒ `server-proxied`,❌ 不硬套 `proxied` 的前缀全名。
       *    eager / lazy 用户配不了:官方 docs/mcp 的 server 字段表(command serverUrl args env cwd headers
       *    authProviderType oauth disabled disabledTools)里没有这一项;二进制里有个内部 proto 字段
       *    `McpToolConfig.enable_lazy_load`,没进文档 ⇒ ❌ 不依赖。
       *  · 聊天面板腿:咕咕那几台经同一份配置文件送(见 session-bundle 的 `units.mcp`),模型经 `call_mcp_tool`
       *    调 ⇒ 与终端腿同一形态,只是 `agy acp` 上咕咕那台叫 `gugu-mcp`(理由见 session-bundle 的 `acpRelayName`)。
       */
      toolNames: {
        kind: 'per-surface',
        surfaces: {
          'acp': {
            kind: 'server-proxied',
            proxyTool: 'call_mcp_tool',
            serverArg: 'ServerName',
            toolArg: 'ToolName',
            server: ANTIGRAVITY_ACP_GUGU_SERVER,
            evidence:
              'agy acp 1.5.3 / 1.5.18(配置文件投递)Linux 2026-11-27 '
              + '+ 假 Gemini 端点:系统提示 `# gugu-mcp\nLazy:\n<tool>`、tools 里是通用的 `call_mcp_tool`,按 '
              + '{ServerName:"gugu-mcp", ToolName, Arguments} 调,假 MCP 收到 tools/call',
          },
          'tui': {
            kind: 'server-proxied',
            proxyTool: 'call_mcp_tool',
            serverArg: 'ServerName',
            toolArg: 'ToolName',
            evidence:
              `agy ${ANTIGRAVITY_CLI_VERSION} MBP 2026-09-24 影子 HOME + 假 Gemini 端点抓上行请求体:tools 多出 `
              + '`call_mcp_tool`,systemInstruction 含「# gugu\nLazy:\ngugu_ping_7731」与「call the tool using the '
              + '`call_mcp_tool` tool」;参数 ServerName / ToolName / Arguments(同一请求的 functionDeclarations)',
          },
        },
      },
    },
    /*
     * ❌ 不再有静态模型表。旧表钉的是 agy CLI 的显示名(「Gemini 3.5 Flash (Medium)」),agy 1.2.9
     * 实测 `--model 'Gemini 3.5 Flash (Medium)'` 报 `model … is not recognized`。ACP 腿的模型目录
     * 由运行中的进程自报(`session/new` 的 `configOptions[category=model]`,由
     * `harness-model-catalog.ts` 读),报模型家族与独立的 thought_level。目录和值都以当前进程为准。
     */
    /**
     * 工作区信任 —— 终端腿的 `agy` 首次进一个目录会先问「trust this folder?」。托管配置根的家,信任由
     * `configRoot.firstRunState` 在托管的 `antigravity-cli/settings.json` 里落(实测与出处见 session-bundle),
     * 与 kimi 同一条路;这里没有第二个写者。
     */
    trust: { kind: 'supported', channel: 'first-run-state' },
    /**
     * 终端腿的消息编码:整段写进 pty 再回车(argv 家的通用注入);`-i <正文>` 是它的启动槽。
     * 首句**不走**启动槽(`startupDelivery: 'delivery-bridge'`),由宿主在这条会话的 gugu MCP 送出 `tools/list`
     * 之后,经同一条 local-session 注入送进去(`providerStartupTurnViaLocalSession`)。
     * 理由(2026-09-24 实测,agy 1.2.9 + 本地假端点):
     *  · `-i` 起:第一轮的 `mcp_servers` 提示段在任何 stdio server 应答之前就拼好了,咕咕的工具第一轮不在;
     *    PreInvocation 钩子里阻塞 3 秒等 MCP 就绪也不行(提示段在钩子之前就定了);
     *  · 不带 `-i` 起、等 `tools/list` 之后再注入:3/3 次第一轮就有 `# gugu` 工具,注入与 `tools/list` 请求
     *    到达只隔 3~4ms 也在(宿主的就绪信号还要更晚:在应答写完之后)。
     * 聊天面板腿不受影响:它的首句走 `session/prompt`(`providerConsumesStartupPrompt(…, 'acp')` 恒真)。
     */
    prompt: {
      kind: 'argv',
      flag: '-i',
      startupDelivery: 'delivery-bridge',
    },
    /**
     * 聊天面板腿 `session/load` / `session/resume`,分叉是标准 `session/fork`(1.5.23 起,`initialize` 报
     * `sessionCapabilities.fork`);终端腿续跑 `--conversation <id>`,而 `agy` 没有任何启动参数能分叉(`agy --help`
     * 全表)⇒ 咕咕在它自己的存档上分叉(`./fork.ts`,经 `sessions.forkSessionInStorage`),宿主随后
     * `--conversation <新 id>` 续跑。
     */
    sessions: {
      kind: 'resumable',
      tuiResume: 'provider-id',
      // `agy` 自己分配会话 id、调用方指定不了,续跑只有 `--conversation <id>` 一条路(官方 docs/cli/commands/resume)。
      // 它另有 `-c`(按 cwd 找「最近一条」),❌ 不拿它当没 id 时的退路;没有原生 id(首轮前就退了)= 起一条新的。(#6335,2026-09-24)
      resumeNeedsProviderId: true,
      fork: 'supported',
    },
    /**
     * 回合边界 —— 终端腿的 hooks 写进咕咕托管那份 `.gemini/config/hooks.json`(写入器与事件映射见 ./hooks.ts)。
     * 实测(agy 1.2.9,影子 HOME):交互终端里每一轮结束 `Stop` 触发一次,stdin 带 `conversationId`、
     * `terminationReason:"NO_TOOL_CALL"`、`fullyIdle:true`。
     * ⚠️ 聊天面板腿读同一份文件,自己跑 PreInvocation / Stop(咕咕的命令在那边没有 `GUGU_HOOK_PORT`,走守卫里的空分支)。
     */
    hooks: {
      kind: 'config',
      scope: 'agent-home',
      supportedEvents: ['session', 'stop'],
    },
    /*
     * 规则文件(GEMINI.md / AGENTS.md / rules 目录):`agy acp` 一处都不读,由咕咕按官方文档的位置读出来、
     *    随会话级背景进第一轮(`acp.readRules`,见 ./rules.ts)。这不是会话包的 `memory` 单元 ——
     *    那一格描述的是「咕咕往 agent 的记忆文件里写东西」,这里是「替它读用户自己写的规则」。
     */
  },
  { icon }
);

/**
 * ACP runs the same host-resolved agy as TUI. Loopback stays out of the proxy for sessions and catalog probes: the child
 * environment's exit merges it (session-core `withLoopbackNoProxy`).
 */
const antigravityAcp = createNativeAcpBehavior(buildAntigravityAcpSpawn, {
  preApprove: preApproveGuguTool,
});

export const provider = registerPluginBehavior(plugin, {
  // 声明了 `auth` 就必须配 `behavior.auth`(framework 直接抛)。
  auth: {
    // 钥匙串 account `antigravity` / 文件凭据 / API key 模式(./auth.ts),登录走同一个启动器。
    checkStatus: (ctx) => antigravityCliAuthStatus(ctx),
    buildLoginCommand: (ctx) => buildAntigravityCliLoginCommand(ctx),
    buildHeadlessLoginCommand: (ctx) => buildAntigravityCliLoginCommand(ctx),
  },
  subscription: antigravitySubscriptionBehavior(),
  sessionBundle: { materialize: materializeAntigravitySessionBundle },
  // 终端腿的分叉:复制 `antigravity-cli/conversations/<id>.db` 并改写 id,宿主再 `--conversation <新 id>`(见 ./fork.ts)。
  sessions: { forkSessionInStorage: (ctx) => forkAntigravityCliSession(ctx) },
  acp: {
    ...antigravityAcp,
    catalogModelSource: 'config-options',
    // agy's open responses carry the plan of the account that opened them.
    observeSessionMetadata: bindAgyTierObservation,
    // 连接会话(带着网关上线开关起的进程)在开第一条会话前选网关;别的会话原样过(见 ./api-key-connection.ts)。
    // 按需加载的 MCP 调用经通用的 `call_mcp_tool` 报上来 ⇒ 认回「哪台的哪个工具」,界面才画得出咕咕的卡片。
    connect: (io, toClient, context) => withGatewayAuthentication(
      antigravityAcp.connect(io, withProxiedMcpIdentity(withLoggedTurnFailures(toClient, context?.harnessLog))),
    ),
    // 模型目录探针照同一份声明认证,否则连接会话的目录读成「需要登录」,输入框列不出连接的模型。
    authenticateWhenAdvertised: ANTIGRAVITY_GATEWAY_AUTH,
    // 用户 skill 它读进了系统提示却不经 ACP 报 ⇒ 咕咕按它认的四处目录补进「/」面板(见 ./skills.ts)。
    discoverCommands: discoverAntigravitySkills,
    // 规则文件它一处都不读 ⇒ 咕咕按官方文档的位置读出来,随会话级背景进第一轮(见 ./rules.ts)。
    readRules: readAntigravityRules,
    // 失败的回合它报成 end_turn ⇒ 认出来按失败结算:Go 版看它自己的日志(见 ./executor-log.ts,接在 `connect` 上),
    // 回复文字与 stderr 两路见 ./turn-failure.ts。
    turnFailure: {
      fromAgentMessage: antigravityFailureFromAgentMessage,
      fromStderrLine: antigravityFailureFromStderrLine,
    },
  },
  // 用户级那一份;❌ 不加 `.agents/mcp_config.json` —— 这条路的 PluginFs 根是 `os.homedir()`,
  // 工作区相对路径会去家目录下找一个永远不存在的文件(静默读空)。
  mcp: antigravityMcpAdapter(),
  // 终端腿:`agy` 外面包一层只换 `agy` 自己 HOME 的启动器(见 `buildAntigravityCommand`)。
  prompt: { buildCommand: buildAntigravityCommand },
  // 终端腿的回合边界与原生会话 id(写进托管根的 hooks.json,见 ./hooks.ts)。
  hooks: buildAntigravityHookConfig(),
  // 信任由 configRoot.firstRunState 在托管配置根里落,这里没有第二个写者。
  trust: { channel: 'first-run-state' },
});

export {
  antigravitySessionBundleDescriptor,
  materializeAntigravitySessionBundle,
} from './session-bundle';
