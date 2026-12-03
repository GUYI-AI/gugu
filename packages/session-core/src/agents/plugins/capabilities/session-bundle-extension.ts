import type { Degradation } from './session-bundle-delivery';

export type ExtensionDelivery =
  | {
      kind: 'declarative-bundle';
      format: 'claude' | 'codex';
      /**
       * 这一包**怎么被引擎激活**。`'skill-roots'` = 包里只有 skill 被铺开,而且不进任何 home:
       * 咕咕在自己的目录里给这条会话建一个 skill 根(`<extension>-<skill>` 链到扩展目录),
       * 由引擎在运行时登记成额外的 skill 根 —— codex 的 app-server `skills/extraRoots/set`。
       * 合成 home 会毁掉授权,用户自己的 home ❌ 动,所以 mcp / hooks 不走这条。
       */
      activation: 'session-dir' | 'isolated-home' | 'skill-roots';
      carries: { mcp: 'manifest' | 'none'; skills: 'manifest'; hooks: 'manifest' | 'none' };
    }
  | {
      kind: 'event-module';
      format: 'opencode';
      scope: 'workspace';
      carries: { mcp: 'none'; skills: 'none'; systemPrompt: 'none'; hooks: 'module' };
    }
  | {
      kind: 'event-module';
      format: 'pi';
      scope: 'workspace';
      carries: { mcp: 'none'; skills: 'none'; systemPrompt: 'module'; hooks: 'module' };
    }
  | { kind: 'none'; degraded: Degradation };

/**
 * #6387 An Agent Skill an installed extension brings (`<dir>/SKILL.md`). Adapters whose
 * per-session plugin folder carries skills natively mount `dir` there; every other session
 * gets it through the catalog in the platform block (name, description, where SKILL.md is).
 */
export interface ExtensionSkill {
  extensionId: string;
  name: string;
  description: string;
  dir: string;
}

/**
 * Whether this harness mounts extension skills itself — a per-session plugin folder that carries
 * skills (claude), or skill roots its engine registers (codex). The rest get the catalog in the
 * platform block instead — never both, so no agent sees the same skill twice.
 */
export function mountsExtensionSkillsNatively(extension: ExtensionDelivery | undefined): boolean {
  return (
    extension?.kind === 'declarative-bundle' &&
    (extension.activation === 'session-dir' || extension.activation === 'skill-roots') &&
    extension.carries.skills === 'manifest'
  );
}

/** Folder name a skill is mounted under: prefixed so two extensions' `notes` never collide. */
export function extensionSkillFolderName(skill: ExtensionSkill): string {
  const folder = skill.dir.split(/[\\/]/).filter(Boolean).pop() ?? skill.name;
  return `${skill.extensionId}-${folder}`;
}
