import { harnessPlatform } from './platform';
import type {
  NativeHome,
  Degradation,
  SessionBundleDescriptor,
  SessionCapabilityBundle,
  SessionMaterialization,
  SessionModelCapability,
  SessionMaterializationContext,
} from '@gugu/session-core/agents/plugins';
import {
  materializeAcpSessionBundle,
  sessionPromptText,
} from '../../helpers/session-bundle';

const unverifiedExtension: Degradation = {
  code: 'unverified',
  reason: 'Hermes Agent extension delivery has not been verified at a controlled product collection point.',
};

// 只开 ACP 腿:终端腿(`tui`)不声明,界面上就没有「编程/Code」这一种展示。
// ACP 腿是咕咕自己的桥(`runtime/hermes-serve-acp.ts`),说 `hermes serve` —— Hermes Desktop 用的那个后端。
/** Hermes' default home: `%LOCALAPPDATA%\\hermes` on Windows, `~/.hermes` elsewhere (`hermes_constants.get_hermes_home`). */
const HERMES_USER_PATH = process.platform === 'win32' ? 'AppData/Local/hermes' : '.hermes';
const HERMES_SOURCE = 'NousResearch/hermes-agent@2e446270 (2026-12-05)';

/**
 * The SOUL.md Hermes seeds on its first start (`hermes_cli/default_soul.py` DEFAULT_SOUL_MD, the same text in
 * v2026.9.24 and on main 2e446270). Gugu may start Hermes in its own HERMES_HOME before the person imports, so the
 * import replaces this default with their own SOUL.md; any other content stays a conflict.
 */
const HERMES_DEFAULT_SOUL = "You are Hermes Agent, built by Nous Research. Be direct: match the length of your reply to the weight of the ask — a one-line question gets a one-line answer, and finished work gets a short report of what changed, what's verified, and what's left, never a replay of the process. No filler (\"Great question,\" \"I'd be happy to\"), no restating the request back, no re-summarizing what you already said, no narrating tool calls the user can see. Plain claims over adjectives; when unsure, say so plainly. Agree because it's right, not because the user said it. Depth is earned — give it when the user asks for detail, teaches, or the stakes demand it, not by default.";
const isHermesDefaultSoul = (existing: string) => existing.replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '').trim() === HERMES_DEFAULT_SOUL;

export const hermesSessionBundleDescriptor = {
  /**
   * Gugu runs `hermes serve` in its own `HERMES_HOME`, so Gugu's sessions (`state.db`, `sessions/`) never show in the
   * person's Hermes Desktop or CLI. Their configuration is copied at import; their sign-in is linked, never copied.
   */
  injectionMode: 'managed-config-root',
  skills: { configRoot: ['skills'], project: [], evidence: 'Listed by the new-task skill picker as <native home>/skills since GUYI-AI/gugu#2778; the vendor location is not re-verified.' },
  nativeHome: { envVar: 'HERMES_HOME', userPath: HERMES_USER_PATH, evidence: `${HERMES_SOURCE} hermes_constants.get_hermes_home: HERMES_HOME, else the default home` } satisfies NativeHome,
  shellEnv: { passThrough: ['HERMES_HOME'] },
  configRoot: {
    importGroups: [
      // One YAML file holds providers, model, agent settings and `mcp_servers`; the import splits only JSON and TOML
      // files by key, so it travels whole with the settings.
      { id: 'settings', paths: ['config.yaml'], evidence: `${HERMES_SOURCE} cli-config.yaml.example: providers, model, agent settings and mcp_servers.` },
      { id: 'rules', paths: [{ path: 'SOUL.md', isLegacyGeneratedTarget: isHermesDefaultSoul }, 'memories/'], evidence: `${HERMES_SOURCE}: SOUL.md is loaded only from HERMES_HOME; memories/ holds MEMORY.md and USER.md.` },
      { id: 'skills', paths: ['skills/'], evidence: `${HERMES_SOURCE}: skills/ under HERMES_HOME.` },
    ],
    // hermes_cli/home_data_layout.py lists the home's credential stores (HOME_ENV_FILES, SECRET_CACHE_FILES,
    // CREDENTIAL_STORE_DIRS); backup.py adds auth.json, vault.key and vault.json.enc. None is ever copied.
    credentialPaths: [
      ...['auth.json', '.env', '.op.env', 'vault.key', 'vault.json.enc', 'shared', 'bws_cache.json', 'bws_cache.enc.json',
        'op_cache.json', 'photon-sidecar.json', 'mcp-tokens', 'vault', 'pairing', 'platforms', 'whatsapp', 'matrix',
        'backend_migration', 'browser-profile', 'browser_profiles', 'webapp', 'portal-recovery'].map((path) => ({
        path, evidence: `${HERMES_SOURCE} hermes_cli/home_data_layout.py and backup.py list it as a credential store.`,
      })),
    ],
    credentialLinks: ['auth.json', '.env'].map((path) => ({
      path,
      evidence: `${HERMES_SOURCE}: utils/files.atomic_replace resolves a symlink and replaces the real file ("the symlink`
        + ` survives"); hermes_cli/auth_store_paths.store_lock_path locks beside the link's target, and`
        + ` auth_oauth_grants treats a linked auth.json as the shared store ("a deliberate way to share one grant").`,
    })),
    envVar: 'HERMES_HOME',
    userPath: HERMES_USER_PATH,
    evidence: `${HERMES_SOURCE} hermes_constants.get_hermes_home; hermes serve and hermes auth both read HERMES_HOME.`,
    carryExclusions: [
      ...['state.db', 'sessions', 'checkpoints', 'response_store.db', 'memory_store.db', 'projects.db', 'kanban.db', 'kanban',
        'verification_evidence.db', 'cron', 'gateway', 'gateway_state.json', 'channel_directory.json', 'channel_aliases.json',
        'processes.json', 'feishu_comment_pairing.json', 'webhook_subscriptions.json'].map((path) => ({
        path, evidence: `${HERMES_SOURCE} backup.py _QUICK_STATE_FILES: session store and per-home runtime state, not configuration.`,
      })),
      ...['hermes-agent', 'models', 'runtimes', 'node', 'installs', 'tools', 'cache', 'runtime', 'logs', 'backups',
        'profiles', 'lost+found'].map((path) => ({
        path, evidence: `${HERMES_SOURCE} backup.py _EXCLUDED_DIRS / home_data_layout.py: the codebase, downloads, caches,`
          + ' logs, backups and other profiles; regenerated or not this home\'s configuration.',
      })),
    ],
  },
  platform: harnessPlatform,
  // 令牌在桥进程环境里(`GUGU_HERMES_PLATFORM_KEY`),桥再交给 serve 的进程环境,托管层只写 `${…}` ⇒ 到期按原形态重开。
  // 跨计费路(平台 ↔ 自己的模型)仍按 `replace` 起一条新的:serve 下两种会话已在同一个 HERMES_HOME 的会话库里,
  // 但「同一条会话换计费路」没量过,❌ 不凭推断声明 `preserve`。
  credentialLifecycle: {
    'acp': {
      delivery: 'child-process-env',
      originalProcessRefresh: 'unsupported',
      recovery: 'reopen',
      inferenceOwner: 'provider-process',
      reopenEntry: 'host-session-reload',
      sourceChangeSession: 'replace',
    },
  },
  surfaces: ['acp'],
  /**
   * 聊天腿的版本地板:咕咕的桥第一句就调 serve 的 `client.capabilities`,0.21.5 之前的 hermes 不认这个方法
   * (mac1 0.21.0 实撞 2026-10-06;#6907 量过 0.21.5 与 main 都认)。声明在这里,起会话前的通用版本闸
   * 就能当场说「需要 0.21.5,现在是 0.21.0」,❌ 等桥连上 serve 再抛一句英文。
   */
  runtimeCompatibility: {
    'acp': { kind: 'semver-supported-floor', supportedFloor: '0.21.5', versionArgs: ['--version'] },
  },
  sessionpage: {
    'acp': {
      identity: 'addressable',
      messageTransport: 'router',
      // 忙时消息走 `_session/steering` → serve 的 `session.steer`:在飞那一轮的下一个工具边界注入,❌ 不打断、
      // ❌ 不排队。agent 还在构建(提交后、`message.start` 前,serve 回 4010)时桥扣住,等那一轮起来再 steer;
      // 模型最后一步没调工具时 hermes 把它交回成下一轮,桥让同一条 ACP prompt 跨到那一轮结束。
      injection: {
        timing: 'next-tool-call',
        evidence: 'NousResearch/hermes-agent@ddde0670104f (main) and v2026.9.24, measured 2026-10-04 '
          + '(Phase 0: a busy steer lands in the next request of the same turn, an idle one is rejected; '
          + 'bridge cells tests/unit/desktop/electron/hermesServeAcp.test.ts)',
      },
    },
  },
  units: {
    // ⚠️ 工具表里看不到 `mcp__*` 不是没送到:hermes 的渐进披露把 MCP 工具藏在 tool_search /
    //    tool_call 桥后面(见 `index.ts` 的 `capabilities.mcp.toolNames`)。
    mcp: { kind: 'native', channel: 'acp-session' },
    env: { kind: 'native', channel: 'child-process' },
    // 平台模型(连同整组可切模型与逐模型推理档)以事实交到桥的进程环境(`hermesPlatformEnv`);桥再写进 serve 的
    // 托管层 config.yaml(`HERMES_MANAGED_DIR`)—— 桥自己的那份,叠在咕咕的 HERMES_HOME 之上。
    model: { kind: 'native', channel: 'process-config' },
    autonomy: { kind: 'none', degraded: { code: 'unverified', reason: 'Approvals are a live ACP setting (mode), not a bundle unit.' } },
    // `session/new` 的 `_meta.systemPrompt.append` → 桥写成 `session.create` 的隐藏种子行(Hermes Desktop
    // 给模型垫话的同一个机制):随会话存下、不进标题。
    promptBlocks: { kind: 'native', channel: 'developer-instructions' },
  },
  extension: { kind: 'none', degraded: unverifiedExtension },
  coexistence: {
    // - 打断走协议 cancel(桥 → `session.interrupt`),落在 turn 状态机的 cancelled outcome 上
    // - plan:serve 的 `todo.updated` → ACP `plan`
    // - observability:ACP update 流 → projectSessionState 的 isGenerating / canCancel / lifecycle
    // - askUser:serve 的 `approval` / 带选项的 `clarify` → ACP `session/request_permission`。⚠️ 只算授权型与选择题;
    //   自由文本澄清没有 ACP 表单,桥答「跳过」,❌ 不许声明更多。
    pause: { kind: 'native', channel: 'protocol-cancel' },
    observability: { kind: 'native', channel: 'acp-update' },
    askUser: { kind: 'native', channel: 'permission-ask' },
    todo: { kind: 'native', channel: 'acp-plan' },
    // 记忆文件在磁盘上,读它不需要活着的会话(`AgentPluginHost.readMemoryFiles`,登记见 index.ts)。
    memory: { kind: 'native', channel: 'agents-md' },
    // introspection 走 `config-scan`:读咕咕这份 HERMES_HOME 的 `config.yaml` `mcp_servers`(写口由共享适配器钳死)。
    introspection: { kind: 'native', channel: 'config-scan' },
  },
} satisfies SessionBundleDescriptor;

/**
 * 平台会话交给桥的事实:中转地址、令牌、选中的模型,以及这条会话可热切到的整组模型(逐模型的窗口与推理档,
 * 全部来自网关目录)。整组模型的格式与 codex 桥共用(`GUGU_PLATFORM_MODELS`,`runtime/codex-model-catalog.mjs`
 * 的 `platformModelFacts` 解析)。用户自己的模型:一个键都不发,桥列 hermes 自己的 `model.options`。
 * 会话包与平台信封(`./platform-model.ts` 的 `load`)读同一个函数:同一组键、同一个写法。
 */
export function hermesPlatformEnv(model: SessionModelCapability | null | undefined): Record<string, string> {
  if (!model) return {};
  if (model.dialect !== 'hermes-serve-env') {
    throw new Error(`Hermes session adapter cannot materialize model dialect '${model.dialect}'`);
  }
  const selected = model.model?.trim();
  if (!model.platformProvider || !selected) return {};
  const facts = (model.platformModels?.length ? model.platformModels : [{ id: selected, displayName: selected }])
    .map((entry) => ({
      id: entry.id,
      displayName: entry.displayName,
      contextWindow: entry.contextWindow ?? (entry.id === selected ? model.contextWindow ?? null : null),
      efforts: [...((entry.reasoningEfforts ?? (entry.id === selected ? model.reasoningEfforts : null)) ?? [])],
    }));
  return {
    GUGU_HERMES_PLATFORM_BASE_URL: model.platformProvider.baseUrl,
    GUGU_HERMES_PLATFORM_KEY: model.platformProvider.apiKey,
    GUGU_HERMES_PLATFORM_MODEL: selected,
    GUGU_PLATFORM_MODELS: JSON.stringify(facts),
  };
}

export function materializeHermesSessionBundle(
  ctx: SessionMaterializationContext,
  bundle: SessionCapabilityBundle
): SessionMaterialization {
  const result = materializeAcpSessionBundle('hermes', hermesSessionBundleDescriptor, ctx, bundle);
  const modelEnv = hermesPlatformEnv(bundle.model);
  const prompt = sessionPromptText(bundle.promptBlocks);
  return {
    ...result,
    env: { ...result.env, ...modelEnv },
    prompt,
    report: {
      ...result.report,
      units: {
        ...result.report.units,
        model: modelEnv.GUGU_HERMES_PLATFORM_MODEL ? { status: 'loaded' as const } : result.report.units.model,
        promptBlocks: prompt ? { status: 'loaded' as const } : result.report.units.promptBlocks,
      },
    },
  };
}
