import type { CommandItem } from '@gugu/session-ui/react/components';
import { advertisedCommandItems as advertisedCommands } from '@shared/advertised-command-items';
import type { HarnessCatalogState } from '@main/core/agents/harness-model-catalog';

function normalizedQuery(query: string): string {
  return query.trim().toLowerCase();
}

function commandMatchesQuery(command: CommandItem, query: string): boolean {
  if (!query) return true;
  return [command.name, command.label, command.description]
    .filter((value): value is string => !!value)
    .some((value) => value.toLowerCase().includes(query));
}

function matchRank(command: CommandItem, query: string): number {
  const name = command.name.toLowerCase();
  if (name === query) return 0;
  if (name.startsWith(query)) return 1;
  if (name.includes(query)) return 2;

  const label = command.label?.toLowerCase();
  if (label === query) return 3;
  if (label?.startsWith(query)) return 4;
  if (label?.includes(query)) return 5;

  return 6;
}

/**
 * Return provider commands in match-quality order while preserving provider order for ties.
 * An empty query deliberately keeps the provider's advertised order.
 */
export function filterSlashCommands(commands: readonly CommandItem[], query: string): CommandItem[] {
  const normalized = normalizedQuery(query);
  return commands
    .map((command, index) => ({ command, index }))
    .filter(({ command }) => commandMatchesQuery(command, normalized))
    .sort((left, right) => {
      if (!normalized) return left.index - right.index;
      return (
        matchRank(left.command, normalized) - matchRank(right.command, normalized) ||
        left.index - right.index
      );
    })
    .map(({ command }) => command);
}

export function advertisedCommandItems(commands: readonly { name: string; description: string; inputHint?: string }[]): CommandItem[] {
  return advertisedCommands(commands).map((command) => ({ ...command, id: command.name, behavior: 'insert' }));
}

/**
 * The commands a harness advertised to the host's probe of it (`HarnessCatalogState.commands`): what an agent of that
 * harness will take before it has a session of its own (the new-agent composer, a session whose engine has not started).
 */
export function catalogCommandItems(state: HarnessCatalogState): CommandItem[] {
  // Signing in is about models: a harness that wants a sign-in still takes its commands (Gugu's models need none here).
  if ((state.kind !== 'ready' && state.kind !== 'auth-required') || !state.commands) return [];
  return advertisedCommandItems(state.commands.map((command) => ({
    name: command.name, description: command.description, ...(command.input?.hint ? { inputHint: command.input.hint } : {}),
  })));
}

/** One menu order on phone and desktop. Section actions remain attached to their section. */
export function groupSlashItems(
  advertised: readonly CommandItem[],
  prompts: readonly CommandItem[],
  sections: { commands: string; skills: string; prompts: string },
  skillActions: readonly CommandItem[] = [],
): CommandItem[] {
  const commands: CommandItem[] = [], skills: CommandItem[] = [];
  for (const item of advertised) {
    if (item.name.startsWith('$') || item.fileReference) skills.push({ ...item, section: sections.skills });
    else commands.push({ ...item, section: sections.commands });
  }
  return [...commands, ...skills, ...skillActions.map(item => ({ ...item, section: sections.skills })),
    ...prompts.map(item => ({ ...item, section: sections.prompts }))];
}
