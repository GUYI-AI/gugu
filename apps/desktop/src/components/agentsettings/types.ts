import type { ContactUser } from '@gugu/core/shared/types/contacts'

export interface AgentSettingsPaneProps {
  agent: ContactUser
  onClose?: () => void
}

export type AgentSettingsTab =
  | 'profile'
  | 'share-act'
  | 'tasks'
  | 'aimodel'
  | 'webhooks'
