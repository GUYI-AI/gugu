import { useEffect, useMemo, useState } from 'react';
import { retiredAssistantIdOf } from '@gugu/core/shared/retiredAssistant';
import { platform } from '@/platform';
import { reportProductEvent } from '@/lib/diagnostics/productEvents';
import { useReplica, valueOf } from '@/lib/replica';
import { useShellIdentity } from '@/lib/shellIdentity';
import { useThisDeviceId } from '@/store/thisDevice';
import { useNewAccount } from '@/lib/ownedAgents';
import { humanizeRpcError } from '@renderer/features/session-import/humanize-error';
import { tryLocalizeImportError } from '@renderer/features/session-import/import-error-copy';
import { listHasNoSessions } from '@renderer/features/sidebar/sidebar-one-list-empty-rule';
import { toast } from '@renderer/lib/hooks/use-toast';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { useDirectoryDevices, useLiveDeviceSessions } from '@renderer/lib/remote-sessions/session-directory';
import { log } from '@renderer/utils/logger';
import { messageForUser } from '@/lib/userFacingError';
import { composerDrafts, type ComposerDraft } from '../composer-drafts';
import { cardKey, firstScreenCards, type FirstScreenCard } from './first-screen-model';
import { openFirstScreenCard } from './open-first-screen-card';
import { resumeProjectsOfThisComputer } from './resume-projects-replica';

/** True once `value` has become true under this page: what was so when it opened did not happen here. */
function useHappened(value: boolean): boolean {
  const [before] = useState(value);
  return value && !before;
}

export const reportFirstScreenStep = (step: string) => reportProductEvent({ event: 'onboarding_step', step });

/** Seeing the cards, typing and sending, each as it happens while the cards are drawn. */
function useFirstScreenSteps(wanted: boolean, deviceId: string | null, cards: ReturnType<typeof firstScreenCards>, draft: ComposerDraft): void {
  const drawn = wanted && deviceId !== null && cards !== 'pending';
  const typed = useHappened(draft.hasOwnInput);
  const sent = useHappened(draft.creating);
  useEffect(() => { if (drawn) reportFirstScreenStep('home'); }, [drawn]);
  useEffect(() => { if (drawn && typed) reportFirstScreenStep('typed'); }, [drawn, typed]);
  useEffect(() => { if (drawn && sent) reportFirstScreenStep('send'); }, [drawn, sent]);
}

/**
 * The first screen of an account that never had an agent (gugu-dev#2945): this computer's last projects to go on with,
 * filled up to three with examples. null: the page keeps its usual face; 'pending': not known yet, ❌ draw either.
 */
export function useFirstScreen({ enabled, draftKey, askedDeviceId }: { enabled: boolean; draftKey: string; askedDeviceId?: string }) {
  const { locale, translate } = useSessionMessages();
  const shell = useShellIdentity();
  const devices = useDirectoryDevices();
  const directory = useLiveDeviceSessions();
  const localDeviceId = useThisDeviceId();
  const assistantId = retiredAssistantIdOf(shell);
  const listEmpty = useMemo(
    () => listHasNoSessions(devices, directory, localDeviceId, assistantId),
    [devices, directory, localDeviceId, assistantId]
  );
  // Only this computer's own page: the projects and the examples' folders are on it.
  const here = enabled && platform.kind === 'electron' && (!askedDeviceId || askedDeviceId === localDeviceId);
  const noSessions = useNewAccount(here && listEmpty);
  const [picking, setPicking] = useState<string | null>(null);
  const draft = composerDrafts.forKey(draftKey);
  // The press is over and the page is still here: the send failed, or the person took over the words in the box.
  const over = picking !== null && draft.handoff?.words !== undefined && !draft.handoff.sendWhenReady && !draft.creating;
  useEffect(() => { if (over) setPicking(null); }, [over]);
  // The session a press makes ends "no agent yet" while the page is still here: the cards stay until it opens.
  const wanted = here && (noSessions === true || picking !== null);
  const resume = useReplica(resumeProjectsOfThisComputer, wanted ? [] : null);
  const readError = resume.state === 'error' ? resume.error : null;
  useEffect(() => {
    if (readError) log.warn('[first-screen] could not read the projects of this computer', { error: String(readError) });
  }, [readError]);
  const cards = firstScreenCards(resume.state === 'error' ? null : valueOf(resume));
  useFirstScreenSteps(wanted, localDeviceId, cards, draft);
  if (!here) return null;
  if (!wanted) return noSessions === null ? 'pending' as const : null;
  if (!localDeviceId || cards === 'pending') return 'pending' as const;
  const pick = (card: FirstScreenCard) => {
    setPicking(cardKey(card));
    reportFirstScreenStep(`card_${'project' in card ? 'project' : card.example.id}`);
    void openFirstScreenCard(card, { draftKey, deviceId: localDeviceId, locale, translate }).then((went) => {
      if (!went) setPicking(null);
    }).catch((error: unknown) => {
      log.error('[first-screen] could not open a card', { card: 'project' in card ? 'project' : card.example.id, error: String(error) });
      const description = tryLocalizeImportError(humanizeRpcError(error, ''), translate) ?? messageForUser(error);
      toast({ title: translate('firstScreen.failed'), description, variant: 'destructive' });
      setPicking(null);
    });
  };
  const resuming = cards.some((card) => 'project' in card);
  return { title: translate(resuming ? 'firstScreen.resumeTitle' : 'firstScreen.exampleTitle'), cards, picking, hidden: draft.hasOwnInput, pick };
}
