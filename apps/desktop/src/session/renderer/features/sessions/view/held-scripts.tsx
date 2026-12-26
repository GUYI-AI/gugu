import { useEffect, useState } from 'react';
import { log } from '@renderer/utils/logger';
import { Button } from '@renderer/lib/ui/button';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import type { LifecycleScriptType } from '@shared/core/sessions/provisionEvents';
import { useSessionViewContext } from '../session-view-context';
import { workspaceRpc } from '../workspace-backend/workspace-backend';

/** The project's scripts that no longer run by themselves (`@@@scripts-by-hand`): why, and a button for each. */
export function HeldScripts() {
  const { projectId, workspaceId } = useSessionViewContext();
  const { translate } = useSessionMessages();
  const [held, setHeld] = useState<LifecycleScriptType[]>([]);
  const [running, setRunning] = useState<LifecycleScriptType | null>(null);
  useEffect(() => {
    let shown = true;
    setHeld([]);
    if (workspaceId) {
      workspaceRpc(projectId).scripts.held(projectId, workspaceId).then((types) => { if (shown) setHeld(types); },
        (error: unknown) => log.warn('Held scripts not read', { projectId, workspaceId, error: String(error) }));
    }
    return () => { shown = false; };
  }, [projectId, workspaceId]);
  if (!workspaceId || held.length === 0) return null;
  const run = (type: LifecycleScriptType) => {
    setRunning(type);
    // How it failed is said by the script's own notice.
    workspaceRpc(projectId).scripts.run(projectId, workspaceId, type)
      .catch((error: unknown) => log.warn('Held script not run', { type, error: String(error) }))
      .finally(() => setRunning(null));
  };
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-3 py-1 text-xs text-foreground-muted" data-testid="held-scripts">
      <span>{translate('session.heldScripts.why')}</span>
      {held.map((type) => (
        <Button key={type} variant="outline" size="xs" disabled={running !== null} onClick={() => run(type)}>
          {translate(running === type ? 'session.heldScripts.running' : `session.heldScripts.${type}`)}
        </Button>
      ))}
    </div>
  );
}
