import {
  CORE_DEPENDENCIES,
  type DependencyDescriptor,
  buildDescriptorFromProvider,
} from '@gugu/session-core/deps/runtime';
import { pluginRegistry } from '@gugu/session-plugins/agents';

function buildAgentDependencies(): DependencyDescriptor[] {
  return pluginRegistry.getAll().map(buildDescriptorFromProvider);
}

const DEPENDENCIES: DependencyDescriptor[] = [
  ...CORE_DEPENDENCIES,
  ...buildAgentDependencies(),
];
export const AGENT_DEPENDENCIES = DEPENDENCIES.filter(
  (dependency) => dependency.category === 'agent'
);

export function getDependencyDescriptor(id: string): DependencyDescriptor | undefined {
  return DEPENDENCIES.find((d) => d.id === id);
}

