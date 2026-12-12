import { err, ok } from '@gugu/session-shared';
import { toIntegrationError } from '../../../integrations/helpers/error';
import type { ConnectedIntegrationHostContext } from '../../../integrations/host';
import { readTrelloCredentials, trelloGet } from '../../../integrations/impl/trello/client';
import type { TrelloCard, TrelloCardWithContext } from '../../../integrations/impl/trello/types';
import { clampIssueLimit, normalizeSearchTerm } from '../../helpers/provider-inputs';
import { sortByUpdatedAtDesc } from '../../helpers/sort-by-updated-at-desc';
import { defineIssuesPlugin, registerIssuesPluginBehavior } from '../../plugin';
import type {
  IssueGetOpts,
  IssueGetResult,
  IssueListResult,
  IssueSearchOpts,
} from '../../types';
import { resolveTrelloBoards } from './board-resolver';
import { formatTrelloContext } from './context';
import { toIssueData } from './mapper';

const TRELLO_CARD_FIELDS = 'name,desc,url,shortLink,dateLastActivity';

async function searchIssues(
  host: ConnectedIntegrationHostContext,
  opts: IssueSearchOpts
): Promise<IssueListResult> {
  const term = normalizeSearchTerm(opts.searchTerm);
  if (!term) return ok([]);

  const parsedCredentials = readTrelloCredentials(host.credentials);
  if (!parsedCredentials.success) return err(parsedCredentials.error);

  const sanitizedLimit = clampIssueLimit(opts.limit, 20, 200);

  try {
    const boards = await resolveTrelloBoards(parsedCredentials.data);
    if (!boards.length) return ok([]);

    const result = await trelloGet<{ cards?: TrelloCard[] }>(parsedCredentials.data, '/search', {
      query: term,
      idBoards: boards.map((board) => board.id).join(','),
      modelTypes: 'cards',
      board_fields: 'name',
      card_fields: TRELLO_CARD_FIELDS,
      cards_limit: sanitizedLimit,
      card_board: true,
      partial: true,
    });
    const issues = sortByUpdatedAtDesc((result.cards ?? []).map((card) => toIssueData(card)));
    return ok(issues);
  } catch (error) {
    host.log.warn('Trello searchIssues failed', { error });
    return err(toIntegrationError(error, 'Trello', 'Unable to search Trello cards.'));
  }
}

async function getIssue(
  host: ConnectedIntegrationHostContext,
  opts: IssueGetOpts
): Promise<IssueGetResult> {
  const parsedCredentials = readTrelloCredentials(host.credentials);
  if (!parsedCredentials.success) return err(parsedCredentials.error);

  try {
    const card = await trelloGet<TrelloCardWithContext>(
      parsedCredentials.data,
      `/cards/${encodeURIComponent(opts.identifier)}`,
      {
        fields: TRELLO_CARD_FIELDS,
        actions: 'commentCard',
        checklists: 'all',
        board: true,
        board_fields: 'name',
      }
    );
    return ok({ ...toIssueData(card), context: formatTrelloContext(card) });
  } catch (error) {
    host.log.warn('Trello getIssue failed', { error });
    return err(toIntegrationError(error, 'Trello', 'Unable to fetch Trello card context.'));
  }
}

const plugin = defineIssuesPlugin({ integrationId: 'trello' }, { issues: {} }, {});

export const provider = registerIssuesPluginBehavior(plugin, {
  issues: { searchIssues, getIssue },
});
