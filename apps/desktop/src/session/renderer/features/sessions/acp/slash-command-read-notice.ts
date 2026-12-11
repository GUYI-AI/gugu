import { useCallback, useRef } from 'react';
import type { HarnessCatalogState } from '@main/core/agents/harness-model-catalog';
import { requestToasterId } from '@renderer/app/aux-layers';
import { toast } from '@renderer/lib/hooks/use-toast';
import { translateSessionMessage } from '@renderer/localization/locale-store';

export function useSlashCommandReadNotice() {
  const lastReadFailed = useRef(false);
  return useCallback((state: HarnessCatalogState | null, query: string, requery: boolean) => {
    const failed = state?.kind === 'unavailable';
    const shouldWarn = requery ? !lastReadFailed.current : query === '';
    lastReadFailed.current = failed;
    if (failed && shouldWarn) {
      toast({ key: `slash-command-read:${requestToasterId() ?? 'main'}`, tier: 'warning', title: translateSessionMessage('chat.slashCommandReadFailed') });
    }
  }, []);
}
