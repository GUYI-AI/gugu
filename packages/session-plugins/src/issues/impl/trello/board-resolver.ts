import { mapWithConcurrency } from '../../../integrations/helpers/map-with-concurrency';
import { trelloGet } from '../../../integrations/impl/trello/client';
import type { TrelloBoard, TrelloCredentials } from '../../../integrations/impl/trello/types';

const TRELLO_BOARD_FIELDS = 'name,closed,dateLastActivity';
const MAX_TRELLO_BOARDS = 20;

const TRELLO_REQUEST_CONCURRENCY = 5;

export async function resolveTrelloBoards(
  credentials: TrelloCredentials
): Promise<Pick<TrelloBoard, 'id' | 'name'>[]> {
  const [memberBoards, organizations] = await Promise.all([
    trelloGet<TrelloBoard[]>(credentials, '/members/me/boards', {
      filter: 'open',
      fields: TRELLO_BOARD_FIELDS,
    }),
    trelloGet<Array<{ id: string }>>(credentials, '/members/me/organizations', {
      filter: 'members',
      fields: 'id',
    }),
  ]);

  const organizationBoards = await mapWithConcurrency(
    organizations,
    TRELLO_REQUEST_CONCURRENCY,
    (organization) =>
      trelloGet<TrelloBoard[]>(credentials, `/organizations/${encodeURIComponent(organization.id)}/boards`, {
        filter: 'open',
        fields: TRELLO_BOARD_FIELDS,
      })
  );

  const boards = dedupeOpenBoards([...memberBoards, ...organizationBoards.flat()]);
  return sortByLastActivityDesc(boards)
    .slice(0, MAX_TRELLO_BOARDS)
    .map((board) => ({ id: board.id, name: board.name }));
}

function dedupeOpenBoards(boards: TrelloBoard[]): TrelloBoard[] {
  const byId = new Map<string, TrelloBoard>();
  for (const board of boards) {
    if (board.closed || byId.has(board.id)) continue;
    byId.set(board.id, board);
  }
  return [...byId.values()];
}

function sortByLastActivityDesc(boards: TrelloBoard[]): TrelloBoard[] {
  return [...boards].sort(
    (a, b) =>
      new Date(b.dateLastActivity ?? 0).getTime() - new Date(a.dateLastActivity ?? 0).getTime()
  );
}
