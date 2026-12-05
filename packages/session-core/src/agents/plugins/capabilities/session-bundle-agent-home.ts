/** managed-config-root is the default for every harness that declares configRoot. */
export type AgentInjectionMode = 'runtime' | 'managed-config-root';

export type AgentHomeGroupId = 'settings' | 'hooks' | 'mcp' | 'rules' | 'skills' | 'agents' | 'models';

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
  /**
   * Recognize a destination that Gugu or the harness itself wrote (a former Gugu default, or the default a harness
   * seeds on its first start in the managed root, which can now happen before the first import): an import or upgrade
   * replaces it. Anything it does not recognize stays a conflict.
   */
  isLegacyGeneratedTarget?: (existing: string) => boolean;
};

export type AgentHomeImportGroup = {
  id: AgentHomeGroupId;
  paths: readonly AgentHomeImportPath[];
  evidence: string;
};

/** See `AgentConfigRoot.extraEnv`. */
export type AgentConfigRootExtraEnv = {
  name: string;
  value: { managed: string } | { personRoot: string; whenSignIn?: true } | { personHome: string; whenSignIn?: true };
  evidence: string;
};

/** A persistent per-harness root. Declared groups drive fresh import, upgrade and explicit re-import. */
export interface AgentConfigRoot {
  importGroups: readonly AgentHomeImportGroup[];
  /** Never read, copied, hashed or returned to the renderer. */
  credentialPaths: readonly { path: string; evidence: string }[];
  /**
   * Sign-in by reference: when the person brings their sign-in, each of these paths in the managed root becomes a
   * link to the same path in their own root, so both read and renew one store. Declared only by a harness whose own
   * writes keep such a link; each `evidence` cites that. A file link holds only when the harness resolves the link and
   * replaces the real file, and its lock follows the link. A harness that saves by writing a temporary file and
   * renaming it over the old one replaces a file link with its own copy (Kimi: the person's refresh token is then
   * rotated away and their own CLI is signed out), so it links the whole `directory`: the rename then lands in the
   * person's directory. Link its lock directory the same way. `sharesMcpAuthorization`: the linked store also holds
   * the harness's MCP OAuth grants, and the import says they are shared too. `fromHome`: the path is relative to the
   * home (the person's real one, Gugu's for this harness) rather than the root, for a store kept beside it (an XDG data
   * directory next to an XDG config root). Every root-relative path is also a `credentialPaths` entry: it is linked,
   * never copied.
   */
  credentialLinks?: readonly { path: string; evidence: string; directory?: true; sharesMcpAuthorization?: true; fromHome?: true }[];
  /**
   * The harness keeps its sign-in outside this root, in a store its own installation also uses (a keychain item, a
   * data directory). Moving the root cannot separate them: the import says the sign-in is shared and offers no
   * Sign-in choice. `evidence` names the store.
   */
  sharedSignIn?: { evidence: string };
  /**
   * A referenced sign-in whose sign-out, run inside Gugu, removes only Gugu's link to the person's store: the person
   * stays signed in to their own installation. The import says so. `evidence` cites the measured sign-out.
   */
  signOutKeepsPersonSignedIn?: { evidence: string };
  /**
   * The harness keeps its sessions inside the root Gugu moves and the upgrade does not copy them: a Gugu chat opened
   * in the person's own installation cannot resume afterwards. The upgrade gives those chats the ordinary
   * provider-session-missing state, whose card keeps the history and offers a fresh start. `evidence` is where the
   * harness keeps its sessions.
   */
  upgradeLeavesSessions?: { evidence: string };
  /**
   * The harness finds its root only through `HOME`: its launcher runs it with `HOME` = Gugu's home for it (the shadow
   * home), innermost, and the shells it starts get the real `HOME` back (zsh, bash; not fish or nu). The shadow home
   * gets links to the person's macOS keychains, `.ssh`, `.gitconfig` and `.config/git`, so signing, ssh and git run by
   * the agent behave as the person's own. `evidence`: why no variable moves the root.
   */
  homeSwap?: { evidence: string };
  /**
   * Sign-in by reference for a harness that keeps its token in a shared store (a keychain item) but records which
   * account is signed in inside its root: when the person brings their sign-in, these top-level keys of `path` are
   * copied from their root before every start, and nothing else of that file. When their file holds `storedWith`
   * (the token itself, where no keychain was available) there is nothing to reference: the import says so.
   */
  signInPointer?: { path: string; keys: readonly string[]; storedWith: string; evidence: string };
  /**
   * 把这家的配置根挪走的环境变量名(如 `KIMI_CODE_HOME` / `CODEX_HOME` / `CLAUDE_CONFIG_DIR`)。
   *
   * ⚠️ 它必须同时在透传白名单里(这一家的 `shellEnv.passThrough`),否则咕咕算出来的路径**递不到**子进程 ——
   * 登录会写用户那份、会话读咕咕那份,两者永不相遇。有元测试盯着这条。
   */
  envVar: string;
  /** Whether the host should override the child process environment with this root. */
  injectEnv?: boolean;
  /**
   * The harness appends this directory to `envVar` itself (XDG style: `$XDG_DATA_HOME/zero`). The managed root then
   * still ends in it (`userPath` `.local/share/zero`), and `envVar` is given its parent, so the harness lands in that
   * root and no wider: a person's `XDG_DATA_HOME` is never taken for the harness's own root.
   */
  envAppends?: string;
  /**
   * More variables the harness needs besides `envVar` to keep its files in Gugu's root, or to find the person's own
   * store. `managed`: a path inside Gugu's home for this harness (the shadow home), e.g. `XDG_DATA_HOME` →
   * `.local/share`. `personRoot` / `personHome`: a path in the person's own configuration root (where they keep it,
   * their own `envVar` included) or in their real home; given always (a program the vendor installed there) or, with
   * `whenSignIn`, only once the person brought their sign-in (a harness that reads its store from a variable needs no
   * link). Computed per start next to `envVar`; each name must also be in `shellEnv.passThrough`.
   */
  extraEnv?: readonly AgentConfigRootExtraEnv[];
  /** 用户默认那份的位置,**相对 OS home**(如 `.kimi-code`)。❌ 不写绝对路径。 */
  userPath: string;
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
  /** Pure path classifier: primary transcripts define sessions; associated files share their ID. Null is non-session data. */
  historySession?: (path: string) => { id: string; primary: boolean } | null;
  /**
   * The upgrade copies only Gugu's own sessions: those whose `historySession` id equals this key of a session id Gugu
   * recorded for the harness (the person's own sessions in that root stay theirs). Without it the upgrade copies every
   * session in `upgradeHistory`. Gemini names a chat file after the first 8 characters of its id.
   */
  upgradeSessionKey?: (providerSessionId: string) => string;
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
  evidence: string;
}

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

export interface AgentConfigRootCarryExclusion {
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

export interface AgentConfigRootSeedFile {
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
