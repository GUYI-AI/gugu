import { describe, expect, it } from 'vitest';
import { headerConnectionState, headerConnectionWord } from './header-connection-state';

const translate = (key: string) => key;

describe('header connection state', () => {
  it('a machine switching versions shows a live glyph saying it is updating, not nothing', () => {
    expect(headerConnectionState('updating')).toBe('connecting');
    expect(headerConnectionWord('updating', translate)).toBe('machinePicker.updating');
  });

  it('keeps the SSH cause word and says nothing extra for plain states', () => {
    expect(headerConnectionWord('refused', translate)).toBe('remoteHost.ssh.refused');
    expect(headerConnectionWord('offline', translate)).toBeUndefined();
    expect(headerConnectionState('offline')).toBe('device_offline');
  });
});
