import { i18n } from '@/i18n'
import { validateAgentAvatarFileCode, type AgentAvatarValidationCode } from '@gugu/core/cloud/agentAvatar'

export { validateAgentAvatarFileCode, type AgentAvatarValidationCode } from '@gugu/core/cloud/agentAvatar'

export function validateAgentAvatarFile(file: { type: string; size: number }): string | null {
  const code = validateAgentAvatarFileCode(file)
  const keys: Record<AgentAvatarValidationCode, string> = {
    'invalid-type': 'settings.profile.invalidType',
    'too-large': 'settings.profile.tooLarge',
    'empty-file': 'settings.profile.emptyFile',
  }
  return code ? i18n.t(keys[code], { ns: 'agents' }) : null
}
