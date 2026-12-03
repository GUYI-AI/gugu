export const MAX_SESSION_NAME_LENGTH = 64;

export const liveTransformSessionName = (input: string): string =>
  input.toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-zA-Z0-9-]/g, '')
    .replace(/-+/g, '-')
    .slice(0, MAX_SESSION_NAME_LENGTH);

export const normalizeSessionName = (input: string): string =>
  input.toLowerCase()
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^a-zA-Z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SESSION_NAME_LENGTH);
