export interface GeneratedArtifact {
  /** Private to this terminal across host restarts; reuse the stable path on reattach, remove on terminal exit. */
  terminalOwned?: boolean;
  path: string;
  content: string;
  mode: 0o600 | 0o644;
  target?: 'gugu-home' | 'workspace';
}

/**
 * 一个 Gugu 历史上写下、现在要**回收**的工件。apply 层按**逐字节**匹配删除:盘上内容与
 * `content` 深等才删,不等就原样留着(那是用户自己的文件,不是我们的残留),只认自己那份字节。
 * `path` 绝对路径,`target` 决定钳在哪个根下(默认 workspace)。
 */
export interface RetiredArtifact {
  path: string;
  content: string;
  target?: 'gugu-home' | 'workspace';
}

export interface TomlOverlay {
  sourcePath: string;
  path: string;
  patch: Record<string, unknown>;
  /**
   * 补丁与已有值撞了怎么办。
   *
   *  · `'fail'` —— 撞了就抛。用于「读**用户的**文件、写**咕咕的**文件」:那种场景下撞车
   *    意味着咕咕要改写用户的意图,必须响亮地停下。
   *  · `'gugu-owns'` —— **补丁赢**。只用于「读写**咕咕自己那份**配置根」(独立 home):
   *    这些键从头到尾就是咕咕写的,第二次会话把它们改成新值是**正常**的,不是冲突。
   *    ⚠️ 用它的前提是 `sourcePath` 与 `path` 都在咕咕的地盘里 —— 拿它去写用户的文件
   *    就是「静默改用户配置」,正是 `'fail'` 存在的理由。
   */
  conflict: 'fail' | 'gugu-owns';
  mode: 0o600;
}

/**
 * `TomlOverlay` 的 JSON 同形 —— 同一个 source-backed 模式:读**用户当下**那份配置,合并咕咕这一
 * 次会话的补丁,写进**咕咕自己的地盘**,原文件一个字节不动。
 *
 * ⚠️ 存在的理由是 spec 那句「source-backed overlay 每次从用户当前配置生成隔离目标,保留用户
 *    原生配置而不改写原文件」：把引擎的**系统级**配置整份重定向到咕咕的副本时,如果不先把用户
 *    (管理员)那份读进来,就等于在这次会话里静默吞掉了他的策略 —— 那是 fail-open,不是隔离。
 * ⚠️ `conflict` 语义与 `TomlOverlay` 逐字一致:读用户文件、写咕咕文件的场景一律 `'fail'`,
 *    撞了就响亮地停 —— 同名键意味着咕咕要改写用户的意图。
 */
export interface JsonOverlay {
  sourcePath: string;
  path: string;
  patch: Record<string, unknown>;
  conflict: 'fail' | 'gugu-owns';
  /**
   * 这几个顶层键之下,数组按厂商自己的合并语义**拼接**(源在前、补丁在后),不算冲突。
   * 只给厂商明确声明为 concat 的键用(qwen 的 `hooks.<Event>`:settingsSchema 里 mergeStrategy=concat)——
   * 管理员自己的同名事件 hooks 与咕咕的并存,❌ 不因为「同一个事件也有人装了 hook」就拒绝起会话。
   */
  concatArraysUnder?: readonly string[];
  /**
   * Entries under `table` whose first argument is `program` are Gugu's own deliveries into a file many sessions share.
   * Writing this overlay removes those that no session of this app run has written: an older version or a removed App
   * left them there, and the harness lists each as a server with no tools. One written in this run stays, since a
   * session running beside this one may still read it.
   */
  retireUnused?: { table: string; program: string };
  mode: 0o600;
}

export interface GeneratedSymlink {
  sourcePath: string;
  path: string;
  optionalSource: boolean;
  /**
   * 源目录缺失时创建它,而不是跳过。用于「必须落在用户真实 home 的持久化存储」:run-scoped home 是
   * 一次性的,跳过软链就等于把该存储写进用完即弃的目录 —— 数据当场看着正常,下一次 run 才发现没了。
   * 与 optionalSource 互斥(同时为真 = 声明自相矛盾,物化时 fail loud)。
   */
  ensureSourceDirectory?: boolean;
  /**
   * The skill this link mounts. One skill that cannot be linked (a source that went away, a link the OS refuses) is
   * skipped and reported back by name; it does not stop the session's other capabilities from loading.
   */
  skill?: string;
}

/**
 * A run-scoped view of a shared directory: each entry of `sourcePath` is linked into `path`, except the entries this
 * session already wrote there (its artifacts and overlays are applied first), which stay its own. Use it for a config
 * root several sessions read at once, where some files carry one session's values (its MCP token, its model).
 */
export interface DirectorySymlinkOverlay {
  sourcePath: string;
  path: string;
  optionalSource: boolean;
  /**
   * 只接源目录里以这些后缀结尾的**顶层文件**;省略 = 接全部条目(既有行为)。
   *
   * 用于「源目录里只有一部分是跨-run 用户数据」的情形:overlay 的落点常常就是 run-scoped home
   * 自己,把整个用户 home 接过来会和本次 run 要写的配置撞车。按后缀而不是按文件名,是因为
   * 承载状态的文件名往往带 schema 版本号(`state_5.sqlite`);写死文件名的话,上游一升版就**静默**
   * 退回「每次 run 重建一次状态」——没有任何判据会红,只有用户会变慢。
   */
  includeSuffixes?: readonly string[];
}

export interface CapabilityPackage {
  id: string;
  version: string;
  artifacts: readonly GeneratedArtifact[];
}

export type JsonMerge = {
  kind: 'json-merge';
  path: string;
  patch: Record<string, unknown>;
  conflict: 'fail';
  mode: 0o600;
};
