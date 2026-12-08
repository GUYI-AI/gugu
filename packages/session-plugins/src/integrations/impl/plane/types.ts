import z from 'zod';
import { credentialString } from '../../helpers/credentials';
import { normalizeHostedInstanceUrl } from '../../helpers/hosted-instance';

export const PLANE_CLOUD_API_BASE_URL = 'https://api.plane.so';

export const planeCredentialsSchema = z.object({
  apiBaseUrl: credentialString('A valid Plane API base URL is required.')
    .transform((value) => normalizeHostedInstanceUrl(value))
    .pipe(z.string('A valid Plane API base URL is required.')),
  workspaceSlug: credentialString('A Plane workspace slug is required.'),
  apiKey: credentialString('A Plane API key is required.'),
});

export type PlaneCredentials = z.infer<typeof planeCredentialsSchema>;

/** The fields read from Plane's REST API (`/api/v1`); the rest of each response is ignored. */
export type PlaneUser = {
  display_name?: string;
  first_name?: string;
  last_name?: string;
  email?: string;
};

export type PlaneWorkItemSearchItem = {
  id: string;
  name: string;
  sequence_id?: number | string;
  project__identifier?: string;
};

type PlaneWorkItemFields = {
  id: string;
  name?: string;
  sequence_id?: number | string;
  priority?: string;
  description_stripped?: string | null;
  description_html?: string | null;
  created_at?: string;
  updated_at?: string;
};

/** A work item read with `expand=assignees,state,project`. */
export type PlaneWorkItemDetail = PlaneWorkItemFields & {
  assignees: PlaneUser[];
  state: { name?: string; group?: string };
  project: { name?: string; identifier?: string };
};

export type PlaneVerifiedConnection = {
  displayName?: string;
  displayDetail?: string;
  credentials: PlaneCredentials;
};
