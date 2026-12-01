import { Suspense, useState } from 'react';
import { Button } from '@/session/renderer/lib/ui/button';
import { useSessionMessages } from '@/session/renderer/localization/use-session-messages';

import { previewViews, type HistoryDialogProps } from '../preview-view-ports';

export function LegacyDmHistoryDialog({ sessionId, onClose }: HistoryDialogProps) {
  const HistoryDialog = previewViews.historyDialog;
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
