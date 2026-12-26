/** managed-config-root is the default for every harness that declares configRoot. */
export type AgentInjectionMode = 'runtime' | 'managed-config-root';

export type AgentHomeGroupId = 'settings' | 'hooks' | 'mcp' | 'rules' | 'skills' | 'agents' | 'plugins' | 'models';

/**
 * Top-level field selection separates hooks from other settings in the same file.
 * A ../file source is beside the default root. When the person sets envVar, that CLI
 * reads it inside the relocated root, so the source becomes file (target unchanged).
 * A harness must verify that relocation behavior before declaring a sibling source.
 */
export type AgentHomeImportPath = string | {
  path: string;
  keys?: readonly string[];
  omitKeys?: readonly string[];
  target?: string;
  /** Recognize a former Gugu-generated destination that can be replaced during upgrade. */
  isLegacyGeneratedTarget?: (existing: string) => boolean;
  /**
   * A plugin registry: each member of the map at this key (`''`: the document itself) belongs to the plugin it is keyed
   * by, which is imported as one item with its other records and its directories.
   */
  entries?: string;
  /**
   * The harness loads a plugin by this registry: one whose member is gone, or says off (`false` or `enabled: false`),
   * is not loaded. A plugin switched off or uninstalled in the terminal is switched off in Gugu through it.
   */
  enablement?: true;
  /** `entries` is a list, not a map, and this field of a member is the name it belongs to. */
  nameField?: string;
  /** Top-level fields of a registry that a copy of it starts with (its format version). */
  header?: readonly string[];
  /** Fields of a registry's members that only say when the CLI wrote them: not compared. */
  writeTimes?: readonly string[];
  /** The plugins' own directories under this path. */
  directories?: AgentHomePluginDirectories;
};

export type AgentHomePluginDirectories = {
  /**
   * Where the plugin of this name keeps its files, as path segments below the declared path; null when it keeps none
   * here. `records` are what the registries hold under the name, for a harness whose record says where.
   */
  at: (name: string, records: readonly unknown[]) => readonly string[] | null;
  /** The harness loads a directory here that no registry records: each one is a plugin, named by it. */
  listed?: true;
  /** Absolute directories named by the registry that must contain files in this copy. */
  installedPaths?: (records: readonly unknown[]) => readonly string[];
  /** Names the harness writes while running: neither compared nor copied. */
  ignore: readonly string[];
  /** A directory holding this file is a replaced version the harness has yet to delete: not part of the plugin. */
  retired?: string;
};

export type AgentHomeImportGroup = {
  id: AgentHomeGroupId;
  paths: readonly AgentHomeImportPath[];
  evidence: string;
};

/** A persistent per-harness root. Declared groups drive fresh import, upgrade and explicit re-import. */
export interface AgentConfigRoot {
  importGroups: readonly AgentHomeImportGroup[];
  /** Never read, copied, hashed or returned to the renderer. */
  credentialPaths: readonly { path: string; evidence: string }[];
  /**
   * 把这家的配置根挪走的环境变量名(如 `KIMI_CODE_HOME` / `CODEX_HOME` / `CLAUDE_CONFIG_DIR`)。
   *
   * ⚠️ 它必须同时在透传白名单里(这一家的 `shellEnv.passThrough`),否则咕咕算出来的路径**递不到**子进程 ——
   * 登录会写用户那份、会话读咕咕那份,两者永不相遇。有元测试盯着这条。
   */
  envVar: string;
  /** Whether the host should override the child process environment with this root. */
  injectEnv?: boolean;
  /** 用户默认那份的位置,**相对 OS home**(如 `.kimi-code`)。❌ 不写绝对路径。 */
  userPath: string;
  /** Which OS home `userPath` hangs off; the same field as `NativeHome.osHome`. */
  osHome?: NativeOsHome;
  /**
   * 分家时**不带过来**的条目 —— 相对配置根,**必答**,❌ 无默认。
   *
   * Unknown configuration files remain in the settings group so upstream additions
   * are not silently lost. Declared groups determine what the person chooses;
   * credentials, links, databases and oversized files are always excluded.
   *
   * ## 语义
   *
   *  · 条目可以是文件也可以是目录;目录**整棵**跳过。
   *  · 空数组是合法答案(这一家的配置根里确实没有派生物)—— 但它必须是**答出来的**,
   *    ❌ 不给默认值:没人答过 = 没人看过这一家的配置根里有什么。
   *  · 判据按**相对配置根的路径**匹配,`/` 分隔。
   *
   * ⚠️ 每条都要 `evidence` 说清它凭什么**不算**用户配置 —— 排错一条就是静默丢数据,
   *    与漏挑一条同罪;区别只在于这个方向的错要少得多、也更好发现。
   */
  carryExclusions: readonly AgentConfigRootCarryExclusion[];
  /**
   * Pure path classifier: primary transcripts define sessions; associated files share their ID. Null is non-session data.
   * `providerSessionId`: the id Gugu records for this session, when it is not `id`. `appendOnly`: the primary file only
   * ever grows, so a copy that is a byte prefix of it is the same transcript, earlier.
   */
  historySession?: (path: string) => { id: string; primary: boolean; providerSessionId?: string; appendOnly?: true } | null;
  /**
   * What the upgrade brings of the person's own sign-in, by reference, never as a copied credential: `link` files or
   * directories (a trailing `/`) of their root are linked into Gugu's, so a token refresh by either side is seen by both;
   * `keys` copies the named top-level keys of a JSON or dotenv file (API keys, pointers such as which account is signed
   * in) when Gugu's file lacks them; `*_KEY` names every key with that suffix.
   */
  signIn?: { link?: readonly string[]; keys?: readonly { path: string; keys: readonly string[] }[]; evidence: string };
  /**
   * Sessions that cannot be resumed without another one (a Codex thread needs the threads it spawned and the rollouts
   * it was forked from): widens a selection of recorded ids, reading the root they are carried from.
   */
  historyClosure?: (root: string, ids: { has(id: string): boolean }, signal?: AbortSignal) => Promise<{ has(id: string): boolean }>;
  /** Existing installs only. Each edit removes a known Gugu-generated entry before import snapshots it. */
  legacyCleanup?: readonly {
    path: string;
    update: (fs: Pick<import('../../runtime/fs').PluginFs, 'read' | 'write'>, path: string) => Promise<void>;
  }[];
  /**
   * 这两条事实的出处 —— 解析式在哪、或官方文档哪一页。
   * ⚠️ 写死一个目录名而不给出处,下个版本它改了名就没人知道。
   */
  evidence: string;
  /**
   * 首次铺这份独立 home 时**顺手写下**的文件 —— 相对配置根,已存在就不动。
   *
   * 用途:引擎的「首次运行」询问在独立 home 里会**重新问一遍**(它们按目标目录记账,
   * 而咕咕这份是个新目标)。这些问题往往默认答案就是错的 —— kimi 的
   * 「Migrate from kimi-cli」默认停在「Migrate now」,而它会拿用户的旧配置盖掉咕咕
   * 刚写好的平台模型。⇒ 由这一家声明「这些问题在我这份 home 里已经答过了」。
   *
   * ⚠️ 这是**声明式**的,一家一条 —— ❌ 别在 `ensureAgentHome` 里按 providerId 分支:
   *    独立 home 不会只有一家用(owner 2026-08-28 明说)。
   * ⚠️ 每条都要 `evidence`:这些是引擎的**内部**约定,文档里通常没有,只能靠实测 ——
   *    没有出处的话,下个版本它换了机制没人知道该去哪儿复查。
   */
  seedFiles?: readonly AgentConfigRootSeedFile[];
  /** Dynamic first-run/trust state applied by the shared host write port per spawn. */
  firstRunState?: readonly AgentFirstRunState[];
}

/**
 * 用户自己那份配置根(配置、登录态、会话记录都在下面)。与托管的 `configRoot` 无关:runtime 的家也有它。
 * `envVar` 覆盖默认的 `~/<userPath>`;候选只经 `nativeHomeRoots`(helpers)算,❌ 各处自己拼。
 */
export interface NativeHome {
  envVar: string;
  /** 相对 OS home,如 `.codex`。 */
  userPath: string;
  /** Which OS home `userPath` hangs off when `envVar` is unset; see `NativeOsHome`. */
  osHome?: NativeOsHome;
  evidence: string;
}

/**
 * The OS home a harness's own default root hangs off. Absent = HOME / USERPROFILE (what Node's `os.homedir()` and
 * most harnesses read). `'profile'` = the account's profile folder, which on Windows ignores USERPROFILE (Rust
 * `dirs::home_dir`, e.g. Codex). Resolved only by `harnessOsHome` (helpers), ❌ each caller its own guess.
 */
export type NativeOsHome = 'profile';

/**
 * #1800 这一家**自己**读技能(`<目录>/<名字>/SKILL.md`)的那几处 —— 新建任务的技能选择器、市场「技能」页的项目只读组、
 * 用户技能库(它就是各家用户级目录的实时视图)和「这一家自己已有同名的就不再挂」都只读这一份,❌ 各处另写目录表。
 *
 * - `configRoot`:相对这一家**正在读的**配置根(托管了就是托管那份;解析见宿主 `harnessSkillDirs`)。
 * - `home`:相对 OS home 的共享目录(如 `.agents/skills`,几家都读)。
 * - `project`:相对项目目录。
 * - `builtIn`:配置根里这一家自带、自己会重新长出来的(如 Codex 的 `skills/.system`)—— 不算用户的技能。
 *
 * 没声明 = 咕咕没核实过这一家读哪里:用户技能照样经平台块的清单送到,只是这一家自己的那份列不出来。
 */
export interface HarnessSkills {
  configRoot?: readonly string[];
  home?: readonly string[];
  project: readonly string[];
  builtIn?: readonly string[];
  evidence: string;
}

/**
 * 用户 shell 里**这一家自己的**环境变量名(品牌前缀、它自己的数据根、它自己的模型旋钮)。
 * 多家共用的厂商 SDK 约定(`OPENAI_API_KEY`、`AWS_*`、`GOOGLE_*`…)不在这里,在 session-core `agent-env.ts`。
 * 宿主取全部注册插件的并集:白名单对每条会话一样(一个名字只是「这一家会读」,别家不读也无害)。
 */
export interface ShellEnv {
  /** 从用户 shell 透传给 agent 进程。 */
  passThrough?: readonly string[];
  /** 咕咕自己给这一家的那几格:用户 shell 里同名的 export ❌ 透传(否则面板写着 A、跑起来是 B)。 */
  denied?: readonly string[];
}

/** How this harness runs inside Gugu's sandbox. Only what differs per harness; the shared rules are in `sandbox-plan.ts`. */
export interface HarnessSandbox {
  /** Files and folders of the person's config root that come along, read-only: skills and instructions, never settings, plugins, MCP servers or hooks. */
  bring: readonly string[];
  /** Variables it takes its temp folder from, besides TMPDIR. */
  tmpEnv?: readonly string[];
  /** What this start tells it to read of Gugu's own files, from where its adapter put that. */
  given(start: { sessionMeta?: unknown; capabilitySpawnEnv?: Readonly<Record<string, string>> }): readonly string[];
  evidence: string;
}

interface AgentConfigRootCarryExclusion {
  /** Stream existing session histories during upgrade. */
  upgradeHistory?: boolean;
  /** 相对**配置根**的路径(如 `bin`、`cache`、`mcp.json`)。❌ 绝对路径、❌ `..`。 */
  path: string;
  /**
   * 它凭什么**不算**用户配置 —— 实测出处,或官方文档哪一页。
   * 两类正当理由:① 引擎自己会重新长出来(缓存/日志/下载的二进制/临时目录);
   * ② 咕咕自己会往这份配置根写它(带用户那份过来只会被覆盖)。
   * ⚠️ ❌ 不接受「看着不重要」「体积大」:体积大不是判据,**能不能重新长出来**才是。
   */
  evidence: string;
}

interface AgentConfigRootSeedFile {
  /** 相对**配置根**的路径(如 `.skip-migration-from-kimi-cli`)。❌ 绝对路径、❌ `..`。 */
  path: string;
  /** 文件内容。存在性本身就是信号时给空串。 */
  content: string;
  /** 这个文件是怎么测出来的 —— 谁在什么条件下写下了它。 */
  evidence: string;
}

export type AgentFirstRunStateFormat = 'json' | 'toml' | 'doc';

export type AgentFirstRunStateContext = {
  cwd: string;
  homeRoot: string;
};

export interface AgentFirstRunState {
  /** Relative to the provider config root (or computed from this spawn's context). */
  relPath: string | ((ctx: AgentFirstRunStateContext) => string);
  format: AgentFirstRunStateFormat;
  /** Returns key/value entries for this spawn's workspace. */
  entries: (ctx: AgentFirstRunStateContext) => Record<string, unknown>;
  evidence: string;
}
