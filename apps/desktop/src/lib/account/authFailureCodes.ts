// GoTrue session failures; only interpret them at a known authentication boundary.
export const PERMANENT_AUTH_CODES = new Set(['session_not_found', 'session_expired', 'refresh_token_not_found',
  'refresh_token_already_used', 'user_not_found', 'user_banned'])
