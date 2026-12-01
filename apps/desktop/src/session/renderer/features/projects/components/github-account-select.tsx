import { Badge } from '@renderer/lib/ui/badge';
import type { SessionMessageKey } from '@renderer/localization/messages';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import type { GitHubCredentialSource } from '@shared/github';

// "GitHub CLI" and "OAuth" are proper nouns shown verbatim in both locales; the
// two descriptive sources are translated.
const GITHUB_SOURCE_VERBATIM: Partial<Record<GitHubCredentialSource, string>> = {
  cli: 'GitHub CLI',
  emdash_oauth: 'OAuth',
};

const GITHUB_SOURCE_KEYS: Partial<Record<GitHubCredentialSource, SessionMessageKey>> = {
  device_flow: 'projects.github.sourceDeviceFlow',
  secure_storage: 'projects.github.sourceSavedToken',
};

export function GitHubDefaultAccountBadge() {
  const { translate } = useSessionMessages();
  return (
    <Badge
      variant="secondary"
      className="rounded-md border-foreground/10 bg-background-2 text-foreground"
    >
      {translate('projects.github.default')}
    </Badge>
  );
}

export function GitHubCredentialSourceBadge({ source }: { source: GitHubCredentialSource }) {
  const { translate } = useSessionMessages();
  const key = GITHUB_SOURCE_KEYS[source];
  return (
    <Badge
      variant="outline"
      className="rounded-md border-foreground/10 bg-transparent text-foreground-muted"
    >
      {key ? translate(key) : GITHUB_SOURCE_VERBATIM[source]}
    </Badge>
  );
}
