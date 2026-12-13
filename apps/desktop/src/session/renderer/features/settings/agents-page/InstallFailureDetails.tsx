import { PlatformCopyButton } from '@/components/markdown/PlatformCopyButton';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import type { AgentInstallErrorPresentation } from './agent-install';

/**
 * The one place an install or update failure's details are drawn (agent card, settings row, failure toast). Collapsed
 * by default under the failure's first line; the copy button takes that line and the details together, which is what
 * a user pastes into a bug report.
 */
export function InstallFailureDetails({ failure }: { failure: AgentInstallErrorPresentation }) {
  const { translate } = useSessionMessages();
  if (!failure.diagnostic) return null;
  const text = `${failure.message}\n\n${failure.diagnostic}`;
  return (
    <details className="mt-1 text-xs text-foreground-muted" data-testid="install-failure-details">
      <summary className="cursor-pointer">{translate('agentsPage.errorDetails')}</summary>
      <div className="relative mt-2">
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all pr-7">{failure.diagnostic}</pre>
        <div className="absolute right-0 top-0">
          <PlatformCopyButton text={text} kind="code" />
        </div>
      </div>
    </details>
  );
}
