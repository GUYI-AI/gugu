import z from 'zod';
import { credentialString } from '../../helpers/credentials';

export const jiraCredentialsSchema = z.object({
  siteUrl: credentialString('Jira site URL is required.')
    .refine(isHttpUrl, 'Jira site URL must be a valid HTTP(S) URL.')
    .transform((value) => value.replace(/\/+$/, '')),
  email: credentialString('Jira email is required.'),
  apiToken: credentialString('Jira API token is required.'),
});

export type JiraCredentials = z.infer<typeof jiraCredentialsSchema>;

/** Atlassian Document Format, as Jira Cloud returns rich text such as an issue's description. */
export type JiraAdfNode = {
  type?: string;
  text?: string;
  content?: JiraAdfNode[];
};

/** The fields read from Jira Cloud's REST API (`/rest/api/3`); the rest of each response is ignored. */
export type JiraUser = {
  displayName?: string;
  name?: string;
};

export type JiraIssue = {
  key: string;
  fields: {
    summary?: string;
    description?: JiraAdfNode | string | null;
    status?: { name?: string } | null;
    assignee?: JiraUser | null;
    project?: { name?: string } | null;
    updated?: string;
  };
};

export type JiraVerifiedConnection = {
  displayName?: string;
  displayDetail?: string;
  credentials: JiraCredentials;
};

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}
