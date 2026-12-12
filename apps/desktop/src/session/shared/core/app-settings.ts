import { DEFAULT_SESSION_VIEW } from '@shared/core/sessions/new-session-defaults';
import type { AgentProviderId } from '@gugu/session-plugins/agents';
import z from 'zod';
import { autoReviewModelSchema } from '@gugu/session-core/models/auto-review-model';
import { BROWSER_ISOLATED_PROFILE_ID } from '@shared/browser';
import {
  TERMINAL_FONT_SIZE_MAX,
  TERMINAL_FONT_SIZE_MIN,
  TERMINAL_SHELL_IDS,
} from '@shared/core/terminals/terminal-settings';
import { openInAppIdSchema } from '@shared/openInApps';
import { SESSION_TITLE_INSTRUCTIONS_MAX } from '@shared/core/sessions/session-title-namer';
import { ENVIRONMENT_IMPORT_CATEGORIES } from '@shared/core/session-import/environment-import';
import { COMMANDS } from '@shared/commands';
import { CHAT_FONT_SIZES, MESSAGE_DENSITIES, VOICE_INPUT_LANGUAGES, type DevicePreferences } from '../../../../shared/device-preferences';
import { isGuguPermissionMode, type GuguPermissionMode } from '@gugu/session-core/acp/client';

const projectSettingsSchema = z.object({
  tmuxByDefault: z.boolean(),
});

const localProjectSettingsSchema = z.object({
  defaultProjectsDirectory: z.string(),
  writeAgentConfigToGitIgnore: z.boolean(),
});

const notificationSettingsSchema = z.object({
  enabled: z.boolean(),
  sound: z.boolean(),
});

const sessionSettingsSchema = z.object({
  autoGenerateName: z.boolean(),
  autoApproveByDefault: z.boolean(),
  autoTrustWorktrees: z.boolean(),
  preserveNameCapitalization: z.boolean(),
  /**
   * #3005 离开时压缩长对话(Claude Code 会话,赶在一小时提示缓存过期前)。关掉对已经在跑的会话立刻生效;
   * 与 Claude Code 自己的 `idleCompaction` 是「任一关了就不压」。推到运行时见 acp/idle-compaction-setting.ts。
   */
  idleCompaction: z.boolean(),
  includeIssueContextByDefault: z.boolean(),
  /**
   * #7337 咕咕给会话起名用的平台模型(按积分计费,记在这条会话的 agent 名下);null = 不用模型起名,
   * 标题留在 harness 起的名或首轮兜底上。出厂值见 `SESSION_TITLE_DEFAULT_MODEL`。
   */
  titleModel: z.string().min(1).nullable(),
  /** 起名时追加给模型的风格要求(「用英文」「前面带项目名」);改不了输出格式与「首轮当数据」那两条硬规则。 */
  titleInstructions: z.string().max(SESSION_TITLE_INSTRUCTIONS_MAX),
});

const terminalSettingsSchema = z.object({
  /**
   * 设置 → 通用里的「终端」开关:终端的入口与界面给不给人看,新会话走编程(开)还是通用(关)。
   * `null` = 还没定 —— 启动时按老用户迁移规则算一次写回(terminal-visibility.ts),之后只由人来改。
   * ❌ 不管 agent 自己能不能跑 pty 会话。
   */
  enabled: z.boolean().nullable(),
  fontFamily: z.string().optional(),
  fontSize: z.number().min(TERMINAL_FONT_SIZE_MIN).max(TERMINAL_FONT_SIZE_MAX).optional(),
  autoCopyOnSelection: z.boolean(),
  macOptionIsMeta: z.boolean(),
  defaultShell: z.enum(TERMINAL_SHELL_IDS),
});

/** @@@device-preferences — this device's own preferences (shared/device-preferences.ts); main applies theme, language and tray badge. */
const devicePreferencesSchema = z.object({
  chatFontSize: z.enum(CHAT_FONT_SIZES).default('standard'),
  messageDensity: z.enum(MESSAGE_DENSITIES).default('standard'),
  theme: z.enum(['light', 'dark', 'system']),
  locale: z.enum(['system', 'zh-CN', 'en-US']),
  voiceInputLanguage: z.enum(VOICE_INPUT_LANGUAGES).default('follow'),
  voiceInputModel: z.string().min(1).nullable().default(null),
  sidebarTint: z.boolean(),
  trayBadge: z.boolean(),
  chatMessages: z.boolean(),
  chatSound: z.boolean(),
  meetingReminder: z.boolean(),
  composerListeningHint: z.boolean().default(true),
  composerMentionHint: z.boolean().default(true),
  groupDetailsEntryHint: z.boolean().nullable().default(null),
  composerListeningIntroSeen: z.boolean().default(false),
}) satisfies z.ZodType<DevicePreferences>;

/** Commands folded into another one: a key the user gave the old one is the other's, unless that has its own. */
const MERGED_COMMANDS = {
  'session.viewTerminals': 'session.newTerminal',
  'session.tabRename': 'session.rename',
  'task.pin': 'session.pinHighlighted',
  'task.archive': 'session.archiveHighlighted',
  'app.zenMode': 'app.toggleLeftSidebar',
  'session.projectHome': 'app.newSession',
} as const satisfies Record<string, keyof typeof COMMANDS>;

function withMergedKeys(stored: unknown): unknown {
  if (typeof stored !== 'object' || stored === null) return stored;
  const keys: Record<string, unknown> = { ...stored };
  for (const [old, now] of Object.entries(MERGED_COMMANDS)) {
    if (typeof keys[old] === 'string' && keys[now] === undefined) keys[now] = keys[old];
  }
  return keys;
}

// The store reads and writes the row through this schema: the next write keeps the moved keys and drops the old ids.
const keyboardSettingsSchema = z.preprocess(withMergedKeys, z
  .optional(
    z.object(
      Object.fromEntries(
        Object.keys(COMMANDS).map((k) => [k, z.string().nullable().optional()])
      ) as Record<keyof typeof COMMANDS, z.ZodOptional<z.ZodNullable<z.ZodString>>>
    ).extend({ vimNavigation: z.boolean().optional() })
  )
  .default({}));

/**
 * Per-provider execution settings stored as host-agnostic overrides.
 * Installation source/path/cli overrides are now stored host-specifically
 * in the HostDependencyStore (KV for local, SSH connection metadata for remote).
 */
export const providerCustomConfigEntrySchema = z.object({
  extraArgs: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
});

export const providerConfigDefaults: Record<string, unknown> = {};

const interfaceSettingsSchema = z.object({
  autoRightSidebarBehavior: z.boolean(),
  /**
   * 这里曾经还有三格:`showLeftSidebarLineChanges` / `showLeftSidebarPrStatus` /
   * `showLeftSidebarTimestamps`。它们是旧版左侧栏那套元数据的开关,咕咕把会话行重画之后
   * 三样元数据要么没了、要么成了常驻 —— 开关**一处消费者都没有**,拨了没反应(#5829,owner:
   * 「如果没人读,那你把这三个给关了吧」)。2026-09-18 连同设置页那三行一起删掉。
   * 第四格 `taskHoverAction`(悬停删除还是归档)同样没有消费者,2026-10-05 随 PR-2 删掉。
   * 第五格是 #2548 一张表侧栏的内部开关:新侧栏成了唯一的桌面侧栏,开关连同旧侧栏一起删掉
   * (interface-legacy-keys.db.test.ts 守着存量库里留下的这一格)。
   * 第六格 `showLeftSidebarStateGroups`(侧栏按状态分二级分类):#2573 删了界面,它从此没有消费者;
   * owner 11-21 定不恢复(「现在这样最简洁」),键一并删掉。
   *
   * 存量用户库里可能还留着这几个键:读的时候只是 mergeDeep 里一格没人问的多余字段,
   * 下一次写这组设置时被 zod 剥掉(`z.object` 默认丢弃未知键),所以不需要迁移。
   * ❌ 别因为「怕存量脏数据」把空开关留在界面上 —— 拨了没反应比没有这个开关更糟。
   */
  /**
   * 指针压到会话行上时,这一行的内容要不要就地变成它的 agent 名字(`Claude 3`)。
   * 开(默认)= 划过一圈就知道每一行是谁;关 = 行上永远只写会话标题,悬浮什么都不换。
   *
   * 为什么给开关:它换掉的是用户正在读的那一行的**内容**,不是多画一个角标 ——
   * 有人要的就是「我扫的是标题,别在我眼皮底下变」(owner 2026-09-18:「变成任务设置中的一个可关的功能选项」)。
   * ❌ 关掉不等于退回 tooltip:关了就是不显示,产品里不存在第二种显示形态。
   */
  showLeftSidebarAgentNameOnHover: z.boolean(),
  hideContextBar: z.boolean(),
  /**
   * 会话页对话视图（#4874）：`single` = 每一行都占满整宽；`double` = 用户消息收到右侧的
   * 无边框胶囊、assistant 回复无气泡（assistant-ui「Base」骨架）。
   *
   * 默认 `double`（owner 2026-09-04：「初始默认改为双栏」）。首版发的是 `single`，理由是
   * 「老用户体验不变」；owner 实测两档后改了主意 —— 双栏才是他要的那一版。默认值只作用于
   * **没动过这个设置的人**：存量用户的选择存在本地，不会被这次改动覆盖。
   */
  chatView: z.enum(['single', 'double']),

  /**
   * 归档前弹不弹确认框。开(默认)= 每次归档都先问;关 = 直接归档。
   *
   * 关掉这一项的正规入口是确认框自己的「不再询问」——用户在真要归档的那一刻决定往后还谈不谈,
   * 而不是先去设置里翻一遍(owner 2026-09-05)。设置页留着这一行是为了**反悔**:勾过之后
   * 没有别的地方能把它调回来。
   *
   * 只管归档。删除会话不受它影响:删除不可撤销,确认不是偏好。
   */
  confirmBeforeArchive: z.boolean(),

  /**
   * GUYI-AI/gugu#2548 C9, the one-list sidebar's two tips (renderer `sidebar-intro.ts`). Named after the two-step intro they
   * were: `collapse` = 侧栏可以收起 not shown yet (it comes up the first time the sidebar is collapsed); `history` = it was;
   * `ended` = both were. Internal, no settings UI.
   */
  sidebarIntro: z.enum(['collapse', 'history', 'ended']),
  /** C9's 智能体历史 tip was shown (it comes up the first time 会话历史 is opened). Also done when `sidebarIntro` is `ended`. */
  sidebarHistoryTipSeen: z.boolean(),
});

const changesViewModeSchema = z.object({
  unstaged: z.enum(['flat', 'tree']),
  staged: z.enum(['flat', 'tree']),
  pr: z.enum(['flat', 'tree']),
});

const browserPreviewSettingsSchema = z.object({ enabled: z.boolean() });

const browserProfileIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,63}$/)
  .refine((value) => value !== BROWSER_ISOLATED_PROFILE_ID);

const browserSettingsSchema = z
  .object({
    defaultProfileId: z.union([browserProfileIdSchema, z.literal(BROWSER_ISOLATED_PROFILE_ID)]),
    relaxCorsForLocalhost: z.boolean(),
    /** The engine new browser tabs use; a tab keeps the one it opened with. */
    kernel: z.enum(['builtin', 'standalone']),
    profiles: z
      .array(
        z.object({
          id: browserProfileIdSchema,
          name: z.string().trim().min(1).max(40),
        })
      )
      .min(1),
  })
  .refine(
    (settings) =>
      new Set(settings.profiles.map((profile) => profile.id)).size === settings.profiles.length
  )
  .refine(
    (settings) =>
      settings.defaultProfileId === BROWSER_ISOLATED_PROFILE_ID ||
      settings.profiles.some((profile) => profile.id === settings.defaultProfileId)
  );

/**
 * `pageCounters`: read the main window's style/layout counters through its debugger while monitoring (on by default;
 * no measurable cost on macOS, 11-07).
 */
const resourceMonitorSettingsSchema = z.object({ enabled: z.boolean(), pageCounters: z.boolean() });

const openInSettingsSchema = z.object({
  default: openInAppIdSchema,
  hidden: z.array(openInAppIdSchema),
});

/** Categories a page no longer has (ChatGPT `projects` and `memories`) may still be stored: they are dropped on read. */
const knownImportCategory = (value: unknown) => (ENVIRONMENT_IMPORT_CATEGORIES as readonly unknown[]).includes(value);
const dataImportSettingsSchema = z.object({
  owners: z.record(z.string(), z.object({
    automatic: z.boolean(),
    sources: z.array(z.string()),
    categories: z.preprocess((value) => Array.isArray(value) ? value.filter(knownImportCategory) : value,
      z.array(z.enum(ENVIRONMENT_IMPORT_CATEGORIES))).optional(),
    categoryAttempts: z.record(z.string(), z.record(z.string(), z.string())).optional(),
    categoryResults: z.array(z.object({ providerId: z.string(), finishedAt: z.number(), items: z.preprocess(
      (value) => Array.isArray(value) ? value.filter((item: unknown) => knownImportCategory((item as { category?: unknown } | null)?.category)) : value,
      z.array(z.object({
        id: z.string(), title: z.string(), category: z.enum(ENVIRONMENT_IMPORT_CATEGORIES),
        status: z.enum(['imported', 'existing', 'conflict', 'skipped', 'failed']).optional(), reason: z.string().optional(),
      })).max(10000)), sessions: z.number().optional() })).max(50).optional(),
  })),
});

const tokenCount = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const contextThresholdsSchema = z.record(z.string().max(500), z.object({
  tokens: tokenCount,
  maximum: tokenCount.optional(),
}).refine(({ tokens, maximum }) => maximum === undefined || tokens < maximum));

export function createAppSettingsSchemas(isValidProviderId: (value: unknown) => value is AgentProviderId) {
  /**
   * 出厂不预选 Agent（2026-09-17）。旧的 Claude 默认值会选到未安装的引擎。
   * `provider-selection.ts` 按本机可用引擎决定新会话的初选，设置仍默认为空。
   */
  const defaultAgentSchema = z
    .custom<AgentProviderId>(isValidProviderId)
    .nullable()
    .optional()
    .default(null);

  /**
   * What the new-session box remembers on this device — one copy, read by the box and by main (an App's spawnAgent),
   * both feeding `rememberedProviderOf` → `resolveSessionProviderSelection` (L11 复核 58: in the window's
   * localStorage main could not see it, and its spawnAgent remembered another engine than the box did).
   * - `lastPicked`: the engine the person picked by hand — kept at the pick, before any session starts;
   * - `lastStarted`: what was last started — its model / platform model / effort / permission mode, and whether its
   *   engine was the person's or the factory guess (a guess must not outrank settings' default agent);
   * - `sessionView`: the shape a new session opens in (code / general).
   */
  const newSessionMemorySchema = z
    .object({
      lastPicked: z.custom<AgentProviderId>(isValidProviderId).nullable().default(null),
      lastStarted: z
        .object({
          provider: z.custom<AgentProviderId>(isValidProviderId),
          model: z.string().optional(),
          effort: z.string().optional(),
          /** The level the person picked by hand (gugu-dev#1579): only it follows a model switch. Absent = the app's level. */
          pickedEffort: z.string().optional(),
          platformModel: z.string().optional(),
          permissionMode: z.custom<GuguPermissionMode>(isGuguPermissionMode).optional(),
          providerChosenByUser: z.boolean(),
        })
        .nullable()
        .default(null),
      sessionView: z.enum(['code', 'general']).default(DEFAULT_SESSION_VIEW),
    })
    .default({ lastPicked: null, lastStarted: null, sessionView: DEFAULT_SESSION_VIEW });

  /**
   * The agents this computer still has to install: kept when the person asks for one (first run, the composer), dropped
   * once a usable copy is here or they cancel. What is left after a restart is installed then.
   */
  const agentInstallsSchema = z
    .object({ wanted: z.array(z.custom<AgentProviderId>(isValidProviderId)).default([]) })
    .default({ wanted: [] });

  const APP_SETTINGS_SCHEMA_MAP = {
    autoReviewModel: autoReviewModelSchema,
    contextThresholds: contextThresholdsSchema,
    localProject: localProjectSettingsSchema,
    project: projectSettingsSchema,
    sessions: sessionSettingsSchema,
    defaultAgent: defaultAgentSchema,
    newSessionMemory: newSessionMemorySchema,
    agentInstalls: agentInstallsSchema,
    dataImport: dataImportSettingsSchema,
    keyboard: keyboardSettingsSchema,
    notifications: notificationSettingsSchema,
    devicePreferences: devicePreferencesSchema,
    openIn: openInSettingsSchema,
    interface: interfaceSettingsSchema,
    terminal: terminalSettingsSchema,
    browserPreview: browserPreviewSettingsSchema,
    browser: browserSettingsSchema,
    resourceMonitor: resourceMonitorSettingsSchema,
    changesViewMode: changesViewModeSchema,
  } as const;

  return { APP_SETTINGS_SCHEMA_MAP, appSettingsSchema: z.object(APP_SETTINGS_SCHEMA_MAP) };
}

export type AppSettings = z.infer<ReturnType<typeof createAppSettingsSchemas>['appSettingsSchema']>;
export type AppSettingsKey = keyof AppSettings;
export type SessionSettings = AppSettings['sessions'];
export type NewSessionMemory = AppSettings['newSessionMemory'];
export type ChangesViewMode = AppSettings['changesViewMode'];
export type ChangesSection = keyof ChangesViewMode;
export type ChangesListViewMode = ChangesViewMode[ChangesSection];
export type ProviderCustomConfig = z.infer<typeof providerCustomConfigEntrySchema>;
