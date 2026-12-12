import z from 'zod';
import { credentialString } from '../../helpers/credentials';
import { normalizeHostedInstanceUrl } from '../../helpers/hosted-instance';

export const forgejoCredentialsSchema = z.object({
  instanceUrl: credentialString('A valid Forgejo instance URL is required.')
    .transform((value) => normalizeHostedInstanceUrl(value))
    .pipe(z.string('A valid Forgejo instance URL is required.')),
  apiToken: credentialString('A Forgejo API token is required.'),
});

export type ForgejoCredentials = z.infer<typeof forgejoCredentialsSchema>;

/** The fields read from Forgejo's REST API (`/api/v1`); the rest of each response is ignored. */
export type ForgejoUser = {
  login?: string;
  full_name?: string;
};

export type ForgejoIssue = {
  number?: number;
  title?: string;
  html_url?: string;
  body?: string | null;
  state?: string;
  updated_at?: string;
  assignee?: ForgejoUser | null;
};

export type ForgejoVerifiedConnection = {
  displayName?: string;
  displayDetail?: string;
  credentials: ForgejoCredentials;
};
