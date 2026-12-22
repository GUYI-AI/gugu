import type { ContactWithProfile } from '@gugu/core/shared/types/contacts'

export interface AgentSettingsPaneProps {
  agent: ContactWithProfile
  onClose?: () => void
}

export type AgentSettingsTab =
  | 'profile'
  | 'instructions'
  | 'share-act'
  | 'tasks'
  | 'aimodel'
  | 'webhooks'
