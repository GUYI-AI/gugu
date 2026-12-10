import { mondayRequest } from '../../../integrations/impl/monday/client';
import type { MondayCredentials } from '../../../integrations/impl/monday/types';

export type MondayColumnValue = {
  id: string;
  /** Monday's column type, e.g. `text`, `long_text`, `doc`, `direct_doc`. */
  type: string;
  text?: string | null;
  value?: unknown;
};

export type MondayItem = {
  id: string;
  name: string;
  updated_at?: string | null;
  group?: { title: string } | null;
  column_values: MondayColumnValue[];
};

export type MondayBoard = {
  id: string;
  name: string;
  url: string;
  items_page: { items: MondayItem[] };
};

export type MondayUpdate = {
  id: string;
  text_body?: string | null;
  created_at?: string | null;
  creator?: { name: string } | null;
};

export type MondayItemWithContext = MondayItem & {
  board: { id: string; name: string; url: string };
  updates: MondayUpdate[];
};

type MondayBoardsQuery = { boards: MondayBoard[] };

type MondayItemsQuery = { items: MondayItemWithContext[] };

type MondayDocExportQuery = {
  export_markdown_from_doc: { markdown?: string | null } | null;
};

const ITEMS_FIELDS = `
  id
  name
  updated_at
  group { title }
  column_values { id type text value }
`;

/** The part of Monday's `ItemsQuery` input this search sends. */
export type MondayItemsQueryParams = {
  rules: Array<{ column_id: string; compare_value: string[]; operator: 'contains_text' }>;
  order_by: Array<{ column_id: string; direction: 'asc' | 'desc' }>;
};

const ORDER_BY_UPDATED_AT_DESC = {
  column_id: '__last_updated__',
  direction: 'desc',
} as const;

export function searchItemsQueryParams(term: string): MondayItemsQueryParams {
  return {
    rules: [
      {
        column_id: 'name',
        compare_value: [term],
        operator: 'contains_text',
      },
    ],
    order_by: [ORDER_BY_UPDATED_AT_DESC],
  };
}

export async function queryMondayBoards(
  credentials: MondayCredentials,
  limit: number,
  queryParams: MondayItemsQueryParams
): Promise<MondayBoard[]> {
  const query = `query ($limit: Int!, $queryParams: ItemsQuery) {
    boards(limit: 20) { id name url items_page(limit: $limit, query_params: $queryParams) { items { ${ITEMS_FIELDS} } } }
  }`;

  const data = await mondayRequest<MondayBoardsQuery>(credentials, query, { limit, queryParams });
  return data.boards;
}

export async function queryMondayItem(
  credentials: MondayCredentials,
  identifier: string
): Promise<MondayItemWithContext | undefined> {
  const query = `query ($itemId: [ID!]!) {
    items(ids: $itemId) {
      id name updated_at
      board { id name url }
      group { title }
      column_values { id type text value }
      updates(limit: 25) { id text_body created_at creator { name } }
    }
  }`;

  const data = await mondayRequest<MondayItemsQuery>(credentials, query, { itemId: [identifier] });
  return data.items[0];
}

export async function exportMondayDocMarkdown(
  credentials: MondayCredentials,
  docId: string
): Promise<string | undefined> {
  const query = `query ($docId: ID!) {
    export_markdown_from_doc(docId: $docId) { markdown }
  }`;
  const data = await mondayRequest<MondayDocExportQuery>(credentials, query, { docId });
  return data.export_markdown_from_doc?.markdown?.trim() || undefined;
}
