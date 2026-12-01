/** 资源库技能进会话时挂在哪个「扩展」名下(Claude 插件目录里的文件夹前缀、平台块里的来源)。 */
export const LIBRARY_SKILL_EXTENSION_ID = 'library';

/**
 * #1800 资源库 → 技能:这台电脑上每个 Agent 都能用的那份技能(owner 11-29「不 harness 共用 skill … 用户级 项目级两层不共用」)。
 *
 * 不另存一份技能:列表是**各家自己用户级技能目录的实时视图**(引用原目录,改了原件就是改了它),外加两类咕咕自己管的 ——
 * 人亲手加的文件夹(仍是引用),和从外部来源(ChatGPT 这类)导入、复制进咕咕目录的。开着的,经会话能力包与 App 的技能
 * 同一条路送进**每一家**会话;那一家自己已经读到同名的,就以它自己的为准。项目级不在这里:各家在项目里自己读,只读列出。
 */
export type LibrarySkillSource =
  /** 某家自己的用户级技能目录(`shared`:几家共读的家目录,如 `~/.agents/skills`)。`readers`:原生读它的那几家。 */
  | { kind: 'harness'; readers: string[]; root: string; shared: boolean }
  /** 人在「添加技能」里选的文件夹,引用原处。 */
  | { kind: 'folder'; path: string }
  /** 从外部来源导入,复制进咕咕的技能目录;`path` 是当时的原处。 */
  | { kind: 'imported'; from: string; path: string };

/** `id`:技能文件夹的真实路径(同一个文件夹被几家共读也只算一个)。开着(`enabled`)才送进会话。 */
export type LibrarySkill = { id: string; name: string; description: string; dir: string; source: LibrarySkillSource; enabled: boolean };

/** 项目里的一个技能:`root` 是相对项目目录的那一层(如 `.claude/skills`),`readers` 是在那里读它的几家。 */
/** A skill an installed, enabled App brings: it reaches every session with the App and is managed on the App's page. */
export type AppSkill = { extensionId: string; app: string; name: string; description: string };

export type ProjectSkill = { name: string; description: string; dir: string; root: string; readers: string[] };

/**
 * One folder of a project (its root, or a folder attached to it) and what the agents read there themselves. A project is
 * a group's folders on this machine (group = project), and each agent reads project-level files from the folder its
 * session runs in, so the read-only view goes folder by folder.
 */
export type ProjectFolderReading<T> = { folder: { kind: 'root' | 'attached'; path: string }; items: T[] };
