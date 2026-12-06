export { appsController } from './controller';
import { join } from 'node:path';
import { localizedManifestText } from '@shared/extensions/catalog';
import { programName } from '@shared/extensions/manifest';
import type { LibraryMcpProvidedServer } from '@shared/mcp-library';
import { EXPERT_SKILL_APP_ID, LIBRARY_SKILL_APP_ID, type AppSkill } from '@shared/skill-library';
import { appServerName, readAppSkills, sessionHostLocale } from '../session-extension-services';
import { appProgramRegistry } from './app-programs';
import { appsService } from './apps-root';

/** The skills enabled Apps bring, read the way sessions read them (`readExtensionSkills`). */
export function enabledAppSkills(): AppSkill[] {
  const service = appsService();
  return service.list().extensions
    .filter(({ manifest }) => manifest.contributes.skills && service.isEnabled(manifest.id))
    .flatMap(({ manifest, rootDir }) => readAppSkills(manifest.id, join(rootDir, manifest.contributes.skills!), () => {})
      .map(({ name, description, dir }) => ({ extensionId: manifest.id, app: manifest.name, name, description, dir })));
}

/**
 * #6387 The extension's name as the person knows it. The record holds only its id: the name is
 * looked up when the panel opens, and an extension uninstalled since the session started — whose
 * programs this session still has — is shown by its id.
 */
export function appLabel(appId: string): { id: string; name: string } {
  // #1800 Skills from the person's skill library come from no App.
  if (appId === LIBRARY_SKILL_APP_ID) return { id: appId, name: sessionHostLocale().startsWith('zh') ? '技能库' : 'skill library' };
  // Skills of the expert the agent carries come from no App either.
  if (appId === EXPERT_SKILL_APP_ID) return { id: appId, name: sessionHostLocale().startsWith('zh') ? '专家' : 'expert' };
  try {
    return { id: appId, name: localizedManifestText(appsService().get(appId).manifest, sessionHostLocale()).name };
  } catch {
    return { id: appId, name: appId };
  }
}

export function appMcpServers(): LibraryMcpProvidedServer[] {
  const apps = appsService();
  const locale = sessionHostLocale();
  return appProgramRegistry.installed().map((program): LibraryMcpProvidedServer => {
    const refusal = appProgramRegistry.agentToolsRefusal(program.extensionId);
    const { manifest } = apps.get(program.extensionId);
    // 命令照 App 清单里写的(`node launch.mjs`、工具模块 `tools.js`;过时版本的宿主程序没有命令),
    // ❌ 咕咕解析后的那一串(本机的 Electron 路径、快照目录)。
    const declared = (manifest.contributes.mcpServers ?? []).find((entry) => programName(entry, program.extensionId) === program.server);
    return {
      key: `app:${program.extensionId}/${program.server}`,
      group: 'apps',
      name: appServerName(program.extensionId, program.server),
      ...(program.outdated ? {} : { transport: 'stdio' as const }),
      ...(declared && 'command' in declared ? { command: declared.command, ...(declared.args?.length ? { args: declared.args } : {}) } : {}),
      ...(declared && 'tools' in declared ? { command: declared.tools } : {}),
      from: [localizedManifestText(manifest, locale).name],
      reach: refusal ? 'off' : apps.disclosure(program.extensionId) === 'full' ? 'every-task' : 'on-demand',
      ...(refusal ? { refusal } : {}),
    };
  });
}

export async function appMcpTools(key: string) {
  const program = appProgramRegistry.installed().find((item) => `app:${item.extensionId}/${item.server}` === key);
  if (!program) throw new Error(`MCP ${key} is not installed here any more`);
  return appProgramRegistry.tools(program);
}
