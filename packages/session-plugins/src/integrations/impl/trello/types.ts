import z from 'zod';
import { credentialString } from '../../helpers/credentials';

export const trelloCredentialsSchema = z.object({
  apiKey: credentialString('Trello API key and token cannot be empty.'),
  apiToken: credentialString('Trello API key and token cannot be empty.'),
});

export type TrelloCredentials = z.infer<typeof trelloCredentialsSchema>;

/** The fields read from Trello's REST API (`/1`); the rest of each response is ignored. */
export type TrelloMember = {
  fullName?: string;
  username?: string;
};

export type TrelloBoard = {
  id: string;
  name: string;
  closed?: boolean;
  dateLastActivity?: string | null;
};

export type TrelloCard = {
  id: string;
  name?: string;
  desc?: string;
  url?: string;
  shortLink?: string;
  dateLastActivity?: string;
  board?: { name?: string };
};

export type TrelloCommentAction = {
  date?: string;
  data: { text?: string };
  memberCreator?: TrelloMember;
};

export type TrelloChecklist = {
  name?: string;
  checkItems?: Array<{ name?: string; state?: string; pos?: number }>;
};

export type TrelloCardWithContext = TrelloCard & {
  actions?: TrelloCommentAction[];
  checklists?: TrelloChecklist[];
};

export type TrelloVerifiedConnection = {
  displayName?: string;
  displayDetail?: string;
  credentials: TrelloCredentials;
};
