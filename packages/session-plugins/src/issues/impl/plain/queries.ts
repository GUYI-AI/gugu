import { plainRequest } from '../../../integrations/impl/plain/client';
import type {
  PlainCredentials,
  PlainThread,
  PlainThreadWithCustomer,
} from '../../../integrations/impl/plain/types';

const THREAD_REF_PATTERN = /^[A-Za-z]+-\d+$/;

/** The fields of `PlainThread`. */
const PLAIN_THREAD_FIELDS = 'id ref title description previewText priority status updatedAt { iso8601 }';
const PLAIN_CUSTOMER_FIELDS =
  'customer { fullName identities { __typename ... on EmailCustomerIdentity { email } } }';

export async function searchPlainThreads(
  credentials: PlainCredentials,
  term: string,
  first: number
): Promise<PlainThread[]> {
  const query = `query SearchThreads($searchQuery: ThreadsSearchQuery!, $first: Int) {
    searchThreads(searchQuery: $searchQuery, first: $first) { edges { node { thread { ${PLAIN_THREAD_FIELDS} } } } }
  }`;
  const data = await plainRequest<{ searchThreads: { edges: Array<{ node: { thread: PlainThread } }> } }>(
    credentials,
    query,
    { searchQuery: { term }, first }
  );
  return data.searchThreads.edges.map((edge) => edge.node.thread);
}

/** A thread by its ref (`T-123`) or id, with its customer; undefined when Plain has no such thread. */
export async function queryPlainThread(
  credentials: PlainCredentials,
  term: string
): Promise<PlainThreadWithCustomer | undefined> {
  const fields = `${PLAIN_THREAD_FIELDS} ${PLAIN_CUSTOMER_FIELDS}`;
  if (THREAD_REF_PATTERN.test(term)) {
    const data = await plainRequest<{ threadByRef: PlainThreadWithCustomer | null }>(
      credentials,
      `query ThreadByRef($ref: String!) { threadByRef(ref: $ref) { ${fields} } }`,
      { ref: term }
    );
    return data.threadByRef ?? undefined;
  }
  const data = await plainRequest<{ thread: PlainThreadWithCustomer | null }>(
    credentials,
    `query Thread($threadId: ID!) { thread(threadId: $threadId) { ${fields} } }`,
    { threadId: term }
  );
  return data.thread ?? undefined;
}
