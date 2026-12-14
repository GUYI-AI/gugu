import { useRosters } from '@/lib/rosterChanges';
import { rendererLogger } from '@/lib/log';
import { messageForUser } from '@/lib/userFacingError';
import { useMemo, useState } from 'react';
import { useReplica, refreshFailure } from '@/lib/replica';
import { Unknown } from '@/components/ui/Unknown';
import { appGiven } from '../market-replicas';
import { ChevronRight } from '@/lib/icons';
import { AppPlacesEditor, AppPlacesSummary } from '@/components/appBundle/AppPlaces';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/Collapsible';
import { placesOfChats, type PlaceChange } from '@shared/extensions/app-places';
import { useChatStore } from '@/store/chatContext';
import { useAuth } from '@/store/auth';
import type { AppsApi } from '../apps-host';
import { useSessionMessages } from '@renderer/localization/use-session-messages';

/**
 * D-30 「给哪些 agent」 on an App's row in 「App」: this computer's agents, all of them (kept with the install), then the
 * person's own agents and groups (kept by the server for the account). The host answers who it is given to (app-given.ts
 * `appGiven`); the places are the chat list's own rows, identities and rosters (`placesOfChats`), never read again for it. Its tools
 * reach the agents chosen at once (a running session at its next call); an App nobody chose for reaches every agent here, and says so.
 * 方案 A: folded, one line saying to whom (`AppPlacesSummary`); open, the install sheet's own editor.
 */
export function AppGivenSection({
  hostKey,
  extensionId: appId,
  api,
  machineName,
  blocked,
}: {
  hostKey: string;
  extensionId: string;
  api: Pick<AppsApi, 'changeAppPlaces'>;
  /** Another machine's App page: its agents, named as that machine's (not 「这台电脑」「本机」). */
  machineName?: string;
  /**
   * Architecture I5: what this computer's switch says before any place does — switched off, or `agents:tools` taken back.
   * Then no agent gets its tools whoever it is given to, and the summary says that, never 「给了：…」.
   */
  blocked?: 'off' | 'revoked';
}) {
  const { translate } = useSessionMessages();
  // No push: the person may have changed it from another computer.
  const reading = useReplica(appGiven, [hostKey, appId]);
  const { chats, identitiesById, chatsRead } = useChatStore('chats', 'identitiesById', 'chatsRead');
  const rosterIds = useRosters(useMemo(() => chats.filter((chat) => chat.kind === 'group').map((chat) => chat.id), [chats]));
  const me = useAuth().user?.id ?? null;
  const given = reading.state === 'value' ? reading.value : null;
  const places = useMemo(
    () => (given && me ? placesOfChats(chats, identitiesById, rosterIds, { me, enabled: new Set([...given.hereGiven, ...given.enabled]) }) : null),
    [given, me, chats, identitiesById, rosterIds],
  );
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
  // A refresh that failed over places read before is said too, the places staying drawn (❌ them shown as current).
  const readFailure = refreshFailure(reading);
  const shownFailure = failed || (readFailure ? messageForUser(readFailure) : '');
  const load = () => {
    setFailed('');
    void appGiven.refresh(hostKey, appId);
  };
  // Its place, the size of the line it becomes (lib/replica.ts): ❌ a 「checking…」 sentence that a fast read replaces at once.
  // Places are the chat list's: before its first read, an empty list is 「not known yet」, not 「no groups」.
  if (reading.state === 'unknown' || !chatsRead) return <Unknown className="w-48" />;
  const change = async (changes: readonly PlaceChange[]) => {
    setBusy(true);
    try {
      // Each change on its own (architecture I9): what another computer changed meanwhile is never written over.
      const result = await api.changeAppPlaces({ extensionId: appId, changes: [...changes] });
      if (!result.success) throw result.error;
      // A write with no version: read again after it (I1).
      await appGiven.refresh(hostKey, appId);
    } catch (error) {
      rendererLogger('actions/app-given-section').error({ error }, 'action failed'); setFailed(messageForUser(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
    {shownFailure && <p role="alert" className="text-sm text-foreground-destructive">
      {shownFailure} <button type="button" className="xp-link" onClick={load}>{translate('apps.retry')}</button>
    </p>}
    {places &&
    // Read again when opened: the person may have changed it from another computer, or an install chose it since.
    <Collapsible data-slot="collapsible" className="xp-row-details" data-testid={`app-given-${appId}`} onOpenChange={(open) => { if (open) load(); }}>
      <CollapsibleTrigger data-slot="collapsible-trigger" className="xp-row-details-toggle">
        <span>{translate('apps.manageGivenTitle')}</span>
        <span className="mg-given-to">
          {blocked
            ? <span data-testid="app-given-blocked">{translate(blocked === 'off' ? 'apps.givenBlockedOff' : 'apps.givenBlockedRevoked')}</span>
            : <AppPlacesSummary places={places} machineName={machineName} />}
        </span>
        <ChevronRight className="size-4" />
      </CollapsibleTrigger>
      <CollapsibleContent data-slot="collapsible-content" className="xp-row-details-body">
        <AppPlacesEditor places={places} machineName={machineName} enabled={new Set(places.filter((place) => place.enabled).map((place) => place.id))} onChange={(changes) => void change(changes)} disabled={busy} />
      </CollapsibleContent>
    </Collapsible>}
    </>
  );
}
