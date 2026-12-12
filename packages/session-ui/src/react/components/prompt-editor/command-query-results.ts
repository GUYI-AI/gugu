import type { CommandItem, CommandQuery } from './types';

type SettledCommandEmpty = {
  emptyLabel: string;
  source: CommandQuery;
  query: string;
  revision: number;
};
export type CommandSuggestionItem = CommandItem | SettledCommandEmpty;

export function isSettledCommandEmpty(item: unknown): item is SettledCommandEmpty {
  return !!item && typeof item === 'object' && 'emptyLabel' in item && 'revision' in item;
}

/** TipTap uses [] for its provisional callback. Use a nonselectable fact for a genuine empty result. */
export async function commandQueryItems(
  source: CommandQuery | undefined, query: string, revision: number, requery = false,
): Promise<CommandSuggestionItem[]> {
  if (!source) return [];
  const result = await (requery ? source(query, true) : source(query));
  if (Array.isArray(result)) return result;
  if (result.items.length > 0 || !result.emptyLabel) return result.items;
  return [{ emptyLabel: result.emptyLabel, source, query, revision }];
}

export function currentCommandEmptyLabel(
  result: CommandSuggestionItem | undefined, source: CommandQuery | undefined, query: string | undefined, revision: number,
): string | undefined {
  return isSettledCommandEmpty(result) && result.revision === revision && result.source === source && result.query === query
    ? result.emptyLabel : undefined;
}
