/** Shared by native recursive and Node's single-directory subscriptions; importing delays loads no native addon. */
export const RESUBSCRIBE_DELAY_MS = 250;
export const MAX_RESUBSCRIBE_DELAY_MS = 30_000;
