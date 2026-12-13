import z from 'zod';
import { credentialString } from '../../helpers/credentials';

export const featurebaseCredentialsSchema = z.object({
  apiKey: credentialString('Featurebase API key is required.'),
});

export type FeaturebaseCredentials = z.infer<typeof featurebaseCredentialsSchema>;

/** The fields read from a post in Featurebase's API (`GET /v2/posts`); the rest is ignored. */
export type FeaturebasePost = {
  slug: string;
  title: string;
  postUrl: string;
  content: string;
  status: { name: string };
  tags: Array<{ name: string }>;
  updatedAt: string;
};

export type FeaturebasePostList = {
  data: FeaturebasePost[];
};

export type FeaturebaseVerifiedConnection = {
  displayName?: string;
  displayDetail?: string;
  credentials: FeaturebaseCredentials;
};
