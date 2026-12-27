import { humanId } from 'human-id';

const MAX_SESSION_NAME_LENGTH = 64;

function sanitizeSessionName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SESSION_NAME_LENGTH);
}

/** A task's name, drawn locally: naming a task must never wait on a host (a failed host call once left send greyed out with no reason). */
export function randomSessionName(): string {
  return sanitizeSessionName(humanId({ separator: '-', capitalize: false }));
}
