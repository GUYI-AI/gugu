import { describe, expect, it } from 'vitest';

import {
  isValidEnvVarName,
  quoteCshArg,
} from '../../../../apps/desktop/electron/session/main/utils/shellEscape';

describe('shell argument helpers', () => {
  it('escapes C shell history markers inside a quoted argument', () => {
    expect(quoteCshArg('hello world!')).toBe("'hello world\\!'");
  });

  it('accepts environment names with digits after the first character', () => {
    expect(isValidEnvVarName('_TOOL2')).toBe(true);
    expect(isValidEnvVarName('2TOOL')).toBe(false);
    expect(isValidEnvVarName('TOOL-NAME')).toBe(false);
    expect(isValidEnvVarName('TOOL=value')).toBe(false);
  });
});
