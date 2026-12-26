import type { HelpLink } from '@gugu/session-core/acp';
import { log } from '@gugu/session-shared/logger';

/**
 * @@@agy-refusal - agy 1.6.4 logs the whole body of a request Google refused: `http_helpers.go` "Failed to make code
 * assist backend request (<url>:<method>): {", the JSON closing at column 0. Its protocol and status line carry only a
 * few words of it (ACP: `⚠ Verification Required`) or nothing, so the log is where the page that lifts a refusal is.
 */
const REFUSED_REQUEST = /^I\d{4} .*\] Failed to make code assist backend request \([^)\s]+:(\w+)\): (\{\r?\n[\s\S]*?^\})\r?$/gm;
const HELP_DETAIL = 'type.googleapis.com/google.rpc.Help';
/** Where Google sends a person about their account. Other google.com hosts serve other people's pages and redirects. */
const HELP_HOSTS = new Set([
  'accounts.google.com', 'support.google.com', 'cloud.google.com', 'console.cloud.google.com', 'console.developers.google.com',
  'developers.google.com',
]);

export type AgyRefusal = { method: string; message: string; helpLink?: HelpLink };

type GoogleError = {
  code?: number;
  message?: string;
  details?: Array<{ '@type'?: string; links?: Array<{ description?: string; url?: string }> }>;
};

let unreadableBodySaid = false;

/** The requests Google refused (HTTP 403) in this log, oldest first. */
export function agyRefusals(text: string): AgyRefusal[] {
  return [...text.matchAll(REFUSED_REQUEST)].flatMap(([, method, body]) => {
    let error: GoogleError | undefined;
    try {
      error = (JSON.parse(body!) as { error?: GoogleError }).error;
    } catch {
      // Said once: the quota probe reads its log several times a second. The parser's message quotes the body, so it
      // stays out of Gugu's log.
      if (!unreadableBodySaid) log.warn('Antigravity logged a refused request whose body is not JSON', { method });
      unreadableBodySaid = true;
    }
    if (error?.code !== 403 || !error.message) return [];
    const helpLink = googleLink(error.details?.find((detail) => detail['@type'] === HELP_DETAIL)?.links?.[0]);
    return [{ method: method!, message: error.message, ...(helpLink ? { helpLink } : {}) }];
  });
}

/** The address comes out of a log, and becomes a button: only an https page on one of those hosts does. */
function googleLink(link: { description?: string; url?: string } | undefined): HelpLink | undefined {
  if (!link?.description || !link.url || !URL.canParse(link.url)) return undefined;
  const { protocol, hostname, href } = new URL(link.url);
  // The address that was checked is the one that opens.
  return protocol === 'https:' && HELP_HOSTS.has(hostname)
    ? { label: link.description, url: href }
    : undefined;
}
