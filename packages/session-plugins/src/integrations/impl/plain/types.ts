import z from 'zod';
import { credentialString } from '../../helpers/credentials';

export const plainCredentialsSchema = z.object({
  apiKey: credentialString('Plain API key cannot be empty.'),
});

export type PlainCredentials = z.infer<typeof plainCredentialsSchema>;

/** The thread fields read from Plain's GraphQL API (`PLAIN_THREAD_FIELDS`). */
export type PlainThread = {
  id: string;
  ref: string;
  title: string;
  description?: string | null;
  previewText?: string | null;
  priority: number;
  status: string;
  updatedAt: { iso8601: string };
};

export type PlainCustomer = {
  fullName: string;
  identities: Array<{ __typename: string; email?: string }>;
};

export type PlainThreadWithCustomer = PlainThread & { customer: PlainCustomer };

export type PlainVerifiedConnection = {
  credentials: PlainCredentials;
};
