import type { Reading } from '@/lib/replica';
import { useAppSettingsKey } from '@renderer/features/settings/use-app-settings-key';
import type { SessionSettings } from '@shared/core/app-settings';

export type NewSessionSettings = Pick<SessionSettings, 'autoGenerateName' | 'autoApproveByDefault'>;

/** The new-task flow seeds its state once, so it waits for these, ❌ starts from defaults. */
export function useSessionSettings(): { settings: Reading<NewSessionSettings>; reload: () => void } {
  const { settings, reload } = useAppSettingsKey('sessions');
  if (settings.state !== 'value') return { settings, reload };
  const { autoGenerateName, autoApproveByDefault } = settings.value.value;
  return { settings: { ...settings, value: { autoGenerateName, autoApproveByDefault } }, reload };
}
