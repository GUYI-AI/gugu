import { GUGU_PERMISSION_MODES, resolveDeclaredPermissionMode, type GuguPermissionMode, type ProviderPermissionModeMap } from '@gugu/session-core/acp/client';
import type { SessionOptionGroup } from '@gugu/session-core/session-record/contract';

/** Why Auto mode is off when the host's options could not be read at all (a failed read, not an unfinished one). */
export const PERMISSION_OPTIONS_UNREADABLE = 'taskConfig.reviewOptionsUnreadable';

type NativePermissionChoice = { id: string; name: string; description?: string };

// Display only: project a saved tier onto the provider's current choices, never infer a missing record.
export function recordedPermissionOptionId(recorded: GuguPermissionMode | null | undefined, modes?: ProviderPermissionModeMap) {
  const tier = recorded && resolveDeclaredPermissionMode(recorded, modes);
  return tier ? modes?.[tier]?.id : undefined;
}

/** The only permission-option assembler. Lifecycle is deliberately not an input. */
export function buildSessionPermissionOptions(input: {
  modeMap?: ProviderPermissionModeMap;
  native?: readonly NativePermissionChoice[];
  review?: { allowed: boolean; reason?: string; byHaiku?: boolean; reviewer?: { label: string; kind: 'platform' | 'connection' } };
  leg?: 'acp' | 'tui';
  structuralFullAccess?: boolean;
}): SessionOptionGroup | null {
  const { modeMap, native, review, leg = 'acp' } = input;
  if (input.structuralFullAccess) return { selected: null, available: [{ id: 'full-access', name: 'sessionSettings.grokPermissionFullAccess', description: 'sessionSettings.grokPermissionWarning' }] };
  if (!modeMap) return native?.length ? { selected: null, available: [...native] } : null;
  const available: SessionOptionGroup['available'] = [];
  for (const tier of GUGU_PERMISSION_MODES) {
    // 规划由 `/plan` 进出(照 Orca),不在档位下拉里。
    if (tier === 'plan' && modeMap['read-only']) continue;
    const declared = modeMap[tier];
    if (!declared || (declared.legs && !declared.legs.includes(leg))) continue;
    const choice = native?.find(item => [declared.id, ...(declared.aliases ?? [])].includes(item.id));
    // A launch-argument tier (`atLaunch`) is no mode the agent reports: its native list never carries it.
    const allowed = tier === 'ai-review' ? !!choice && review?.allowed === true : declared.atLaunch || native === undefined || !!choice;
    available.push({
      id: choice?.id ?? declared.id,
      name: choice?.name ?? declared.id,
      ...(!allowed ? { disabled: true, description: tier === 'ai-review'
        ? review?.reason ?? 'taskConfig.reviewEligibilityUnknown'
        : native ? 'sessionSettings.permissionNativeUnavailable' : 'taskConfig.reviewEligibilityUnknown' } : {}),
      ...(tier === 'ai-review' && review?.byHaiku ? { reviewByHaiku: true } : {}),
      ...(tier === 'ai-review' && allowed && review?.reviewer ? { reviewer: review.reviewer } : {}),
    });
  }
  return available.length ? { selected: null, available } : null;
}
