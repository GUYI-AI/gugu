import { Suspense, useState, type ComponentType } from 'react';
import { Button } from '@/session/renderer/lib/ui/button';
import { useSessionMessages } from '@/session/renderer/localization/use-session-messages';

type HistoryDialogProps = { sessionId?: string; onClose: () => void };

let HistoryDialog: ComponentType<HistoryDialogProps> | undefined;

export function setLegacyDmHistoryView(view: ComponentType<HistoryDialogProps>): void {
  HistoryDialog = view;
}

export function LegacyDmHistoryDialog({ sessionId, onClose }: HistoryDialogProps) {
  return <Suspense fallback={null}>{HistoryDialog && <HistoryDialog sessionId={sessionId} onClose={onClose} />}</Suspense>;
}

/** A separate archive; opening it never selects a chat or a native session. */
export function LegacyDmArchiveButton() {
  const { translate } = useSessionMessages();
  const [open, setOpen] = useState(false);
  return <>
    <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>{translate('legacyDm.archive')}</Button>
    {open && <LegacyDmHistoryDialog onClose={() => setOpen(false)} />}
  </>;
}
