// Shared header glyphs: SSH surfaces add the observed cause and recovery action beside the glyph.
import type { ConnectionState } from '@/components/connection/connectionState';
import { isSshAttention, type HostConnectionState, type Translate } from './connection-status';

export function headerConnectionState(state: HostConnectionState | null): ConnectionState | null {
  if (isSshAttention(state)) return state === 'waitingIdle' ? 'connecting' : 'device_offline';
  switch (state) {
    case 'connected':
      return 'online';
    // The directory still lists it, a cloud computer is asleep / being woken, or the server is switching versions:
    // reads keep retrying and the machine comes back on its own.
    case 'connecting':
    case 'reconnecting':
    case 'asleep':
    case 'waking':
    case 'updating':
      return 'connecting';
    case 'offline':
      return 'device_offline';
    case 'wake-failed':
      return 'connecting';
    case 'sign-in':
    case 'outdated':
    case 'update-failed':
    case null:
      return null;
  }
}

// The word beside the glyph when the glyph alone would mislead: the observed SSH cause, or that the server is updating.
export function headerConnectionWord(state: HostConnectionState | null, translate: Translate): string | undefined {
  if (isSshAttention(state)) return translate(`remoteHost.ssh.${state}`);
  if (state === 'wake-failed') return translate('machinePicker.wakeFailed');
  return state === 'updating' ? translate('machinePicker.updating') : undefined;
}
