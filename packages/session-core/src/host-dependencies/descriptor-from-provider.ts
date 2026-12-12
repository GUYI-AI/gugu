import type { CLIAgentPluginProvider } from '../agents/plugins';
import { harnessSelfUpdateLaunch } from '../agents/plugins/capabilities/session-bundle';
import type { HostDependencyDescriptor } from './capability';
import type { DependencyDescriptor } from './runtime';

/**
 * 一个插件在依赖管理器里的那一行。探测环境(`probeEnv`)关掉自更新,与会话起程序时同一份。
 */
export function buildDescriptorFromProvider(provider: CLIAgentPluginProvider): DependencyDescriptor {
  const { metadata, capabilities } = provider;
  const hostDep: HostDependencyDescriptor = capabilities.hostDependency;
  return {
    id: metadata.id,
    name: metadata.name,
    category: 'agent',
    commands: hostDep.binaryNames,
    ...(hostDep.knownPaths ? { knownPaths: hostDep.knownPaths } : {}),
    skipVersionProbe: hostDep.skipVersionProbe,
    ...(hostDep.programKind ? { programKind: hostDep.programKind } : {}),
    versionArgs: hostDep.versionArgs,
    ...(hostDep.versionLine ? { versionLine: hostDep.versionLine } : {}),
    probeEnv: harnessSelfUpdateLaunch(capabilities.sessionBundle).env,
    docUrl: metadata.websiteUrl,
    updates: hostDep.updates,
    installCommands: hostDep.installCommands,
    uninstall: hostDep.uninstall,
  };
}
