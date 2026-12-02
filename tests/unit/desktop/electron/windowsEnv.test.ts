import { describe, expect, it } from 'vitest';

import {
  getWindowsEnvValue,
  getWindowsPathEnvKey,
  mergeWindowsPath,
  prependWindowsPathEntry,
} from '../../../../apps/desktop/electron/session/main/utils/windows-env';

describe('Windows environment paths', () => {
  const toolsBin = String.raw`C:\Tools\bin`;
  const systemBin = String.raw`C:\Windows\System32`;
  const agentBin = String.raw`C:\Agent\bin`;

  it('resolves environment keys case-insensitively and keeps the existing PATH spelling', () => {
    const env = { Path: toolsBin, AppData: String.raw`C:\Profile\AppData` };

    expect(getWindowsEnvValue(env, 'APPDATA')).toBe(env.AppData);
    expect(getWindowsPathEnvKey(env)).toBe('Path');
  });

  it('prepends a new directory without duplicating differently spelled entries', () => {
    const env = { Path: toolsBin };

    expect(prependWindowsPathEntry(env, String.raw`c:\TOOLS\bin/`)).toBe(false);
    expect(env).toEqual({ Path: toolsBin });
    expect(prependWindowsPathEntry(env, agentBin)).toBe(true);
    expect(env).toEqual({ Path: `${agentBin};${toolsBin}` });
  });

  it('keeps registry order and appends current-only entries', () => {
    const registry = `${systemBin};${toolsBin}`;
    const current = [agentBin, String.raw`c:\tools\BIN/`, systemBin].join(';');

    expect(mergeWindowsPath(registry, current)).toBe(`${systemBin};${toolsBin};${agentBin}`);
  });
});
