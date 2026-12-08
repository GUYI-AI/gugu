import z from 'zod';
import { credentialString } from '../../helpers/credentials';
import { normalizeHostedInstanceUrl } from '../../helpers/hosted-instance';

export const gitLabCredentialsSchema = z.object({
  instanceUrl: credentialString('A valid GitLab instance URL is required.')
    .transform((value) => normalizeHostedInstanceUrl(value))
    .pipe(z.string('A valid GitLab instance URL is required.')),
  apiToken: credentialString('A GitLab API token is required.'),
});

export type GitLabCredentials = z.infer<typeof gitLabCredentialsSchema>;

/** The fields read from GitLab's REST API (`/api/v4`); the rest of each response is ignored. */
export type GitLabUser = {
  username?: string;
  name?: string;
};

export type GitLabProject = {
  id: number;
  name: string | null;
};

export type GitLabIssue = {
  iid: number;
  title: string;
  web_url: string;
  description: string | null;
  state: string;
  updated_at: string;
  assignees?: Array<{ name?: string; username?: string }>;
};

export type GitLabVerifiedConnection = {
  displayName?: string;
  displayDetail?: string;
  credentials: GitLabCredentials;
};
