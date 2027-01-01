import { agentFaceChoices } from './identityFace'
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

export function randomFace(except?: number) {
  const index = Math.floor(Math.random() * (agentFaceChoices.length - (except === undefined ? 0 : 1)));
  return except !== undefined && index >= except ? index + 1 : index;
}

export async function bundledPicture(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error('Avatar unavailable');
  const blob = await response.blob();
  if (!blob.size || blob.type !== 'image/webp') throw new Error('Invalid avatar');
  return new File([blob], 'avatar.webp', { type: blob.type });
}
