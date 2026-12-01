import { AssistantPanelError } from '@gugu/core/cloud/assistantPanel';
import { useMemo } from 'react';
import { useCloudAssistantFiles } from '@/components/assistant/assistant-panel-files';
import type { AssistantHomePlace } from '@/lib/assistantHome';

export type { MemoryEntry } from './assistant-machine';

export type MachineReadiness =
  /** 线连着,可以读。 */
  | 'ready'
  /** 它住的云端宿主收回着:要读就得叫起来(由读的那一块交给系统去叫,❌ 让人按)。 */
  | 'asleep'
  /** 正在叫醒 / 连接中:等一会儿就好。 */
  | 'waiting'
  /** 叫不醒、离线、版本不对:读不了,原因由页上那句说。 */
  | 'unreachable';

export function useAssistantMachine(assistantId: string | null, chatId: string | null, home: AssistantHomePlace | null, chatReadFailed = false) {
  const data = useCloudAssistantFiles(assistantId,chatId,home?.deviceId ?? null);
  const isLoading = !!assistantId && !!home?.deviceId && !chatId && !chatReadFailed;
  const error = useMemo(() => data || isLoading ? null : new AssistantPanelError(home?.deviceId ? 'missing-identity' : 'missing-home','PANEL_IDENTITY_UNAVAILABLE'),[data,home?.deviceId,isLoading]);
  return { data,isLoading,error,refetch: () => data?.panel?.invalidate() };
}
