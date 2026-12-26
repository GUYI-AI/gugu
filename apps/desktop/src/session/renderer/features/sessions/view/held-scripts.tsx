import { useState } from 'react';
import { replica, useReplica, valueOf } from '@/lib/replica';
import { events } from '@renderer/lib/ipc';
import { log } from '@renderer/utils/logger';
import { Button } from '@renderer/lib/ui/button';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { scriptsHeldChannel, type LifecycleScriptType } from '@shared/core/sessions/provisionEvents';
import { useSessionViewContext } from '../session-view-context';
import { workspaceRpc } from '../workspace-backend/workspace-backend';

const heldScripts = replica({
  name: 'heldScripts',
  scope: 'device',
  read: (_owner, projectId: string, workspaceId: string) => workspaceRpc(projectId).scripts.held(projectId, workspaceId),
  // A page that is open keeps what it read; a sandbox may run there for the first time only later.
  watch: { start: () => events.on(scriptsHeldChannel, () => { void heldScripts.refresh(); }) },
});

/** The project's scripts that no longer run by themselves (`@@@scripts-by-hand`): why, and a button for each. */
export function HeldScripts() {
  const { projectId, workspaceId } = useSessionViewContext();
  const { translate } = useSessionMessages();
  const held = valueOf(useReplica(heldScripts, workspaceId ? [projectId, workspaceId] : null));
  const [running, setRunning] = useState<LifecycleScriptType | null>(null);
  if (!workspaceId || !held?.length) return null;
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
