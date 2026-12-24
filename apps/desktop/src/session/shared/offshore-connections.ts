import { CN_BUILD } from '@gugu/core/shared/region'

// Services hosted outside mainland China: the China build does not offer them.
const OFFSHORE_CONNECTIONS = new Set(['asana', 'featurebase', 'forgejo', 'github', 'gitlab', 'jira', 'linear', 'monday', 'notion', 'plain', 'plane', 'trello'])

export function offeredConnections<T extends { id: string }>(entries: T[]): T[] {
  return CN_BUILD ? entries.filter(entry => !OFFSHORE_CONNECTIONS.has(entry.id)) : entries
}
