import type { HarnessCatalogState } from '@main/core/agents/harness-model-catalog';
import { requestToasterId } from '@renderer/app/aux-layers';
import { toast } from '@renderer/lib/hooks/use-toast';
import { translateSessionMessage } from '@renderer/localization/locale-store';

export function noticeSlashCommandReadFailure(state: HarnessCatalogState, query: string): void {
  if (query !== '' || state.kind !== 'unavailable') return;
  toast({ key: `slash-command-read:${requestToasterId() ?? 'main'}`, tier: 'warning', title: translateSessionMessage('chat.slashCommandReadFailed') });
}
