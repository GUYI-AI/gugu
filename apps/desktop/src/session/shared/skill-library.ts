/** 资源库技能进会话时挂在哪个「扩展」名下(Claude 插件目录里的文件夹前缀、平台块里的来源)。 */
export const LIBRARY_SKILL_APP_ID = 'library';

/** The list reads capture 1 as YAML. The detail skips the same block, including any comment on the closing line. */
export const SKILL_FRONTMATTER = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[^\n]*(?:\n|$)/;

/**
 * #1800 资源库 → 技能。不另存一份技能:列表是实时视图(引用原目录),分两类(owner msg:2eed1d6f、msg:0ae0d0b4):
 * - 主列表:人在「添加技能」里加的文件夹(`folder`),这台电脑上每个 Agent 都能用,开着才送进会话;
 * - Imported:某家自己的技能目录(`harness`,含经「导入本机配置」拷进咕咕托管目录的那批)和数据导入复制进来的(`imported`),
 *   按来源(`group`)分组。一个来源一个开关(`shared`):开 = 给所有 Agent,关 = 只给它自己那一家(owner msg:98c39979:
 *   各家自带的技能不该自动共享给别家;反转 #4173)。默认:来源本身是 harness → 关;不是 → 开。
 * 进会话都走会话能力包与 App 技能同一条路;那一家自己已经读到同名的,以它自己的为准。项目级不在这里:各家在项目里自己读,只读列出。
 */
export type LibrarySkillSource =
  /** 某家自己的用户级技能目录(`shared`:几家共读的家目录,如 `~/.agents/skills`)。`readers`:原生读它的那几家。 */
  | { kind: 'harness'; readers: string[]; root: string; shared: boolean }
  /** 人在「添加技能」里选的文件夹,引用原处。 */
  | { kind: 'folder'; path: string }
  /** 从外部来源导入,复制进咕咕的技能目录;`path` 是当时的原处。 */
  | { kind: 'imported'; from: string; path: string };

/**
 * `id`:技能文件夹的真实路径(同一个文件夹被几家共读也只算一个)。`group`:Imported 里的来源(一家 harness 的 id,几家共读的
 * 家目录是 `shared`,数据导入按来源;主列表的没有)。`enabled`:主列表的是这一个技能的开关;Imported 的是它那个来源给不给所有 Agent。
 */
export type LibrarySkill = { id: string; name: string; description: string; dir: string; source: LibrarySkillSource; enabled: boolean; group?: string };

/** Imported 里几家共读的家目录(如 `~/.agents/skills`)那一组。 */
export const SHARED_SKILLS_GROUP = 'shared';

/** A skill an installed, enabled App brings: it reaches every session with the App and is managed on the App's page. */
export type AppSkill = { extensionId: string; app: string; name: string; description: string; dir: string };

/** 项目里的一个技能:`root` 是相对项目目录的那一层(如 `.claude/skills`),`readers` 是在那里读它的几家。 */
export type ProjectSkill = { name: string; description: string; dir: string; root: string; readers: string[] };

/**
 * One folder of a project (its root, or a folder attached to it) and what the agents read there themselves. A project is
 * a group's folders on this machine (group = project), and each agent reads project-level files from the folder its
 * session runs in, so the read-only view goes folder by folder.
 */
export type ProjectFolderReading<T> = { folder: { kind: 'root' | 'attached'; path: string }; items: T[] };
