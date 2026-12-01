import { describe, expect, it } from 'vitest'
import {
  requiredIpcString,
  requiredSessionpageAgentId,
  requiredSessionpageFilePath,
  requiredSessionpageLeg,
} from '../../../../apps/desktop/electron/ipc-args'

// Characterization: pins what the main-process IPC handlers accept and the errors they reject with,
// as they behaved while these checks were still inside main.ts.
const notStrings: unknown[] = [undefined, null, 0, 1, true, {}, [], ['x']]

describe('requiredIpcString', () => {
  it('returns the trimmed string', () => {
    expect(requiredIpcString('  session-1 \n', 'sessionId')).toBe('session-1')
    expect(requiredIpcString('a b', 'sessionId')).toBe('a b')
  })

  it('names the field when the value is missing, blank or not a string', () => {
    for (const value of ['', '   ', '\n\t', ...notStrings]) {
      expect(() => requiredIpcString(value, 'sessionId')).toThrow(new Error('sessionId is required'))
    }
  })
})

describe('requiredSessionpageLeg', () => {
  it('accepts exactly acp and tui', () => {
    expect(requiredSessionpageLeg('acp')).toBe('acp')
    expect(requiredSessionpageLeg('tui')).toBe('tui')
  })

  it('rejects anything else, including padded or differently cased values', () => {
    for (const value of [' acp', 'tui ', 'ACP', 'Tui', 'gui', '', ...notStrings]) {
      expect(() => requiredSessionpageLeg(value)).toThrow(new Error('surface must be acp or tui'))
    }
  })
})

describe('requiredSessionpageAgentId', () => {
  it('returns the trimmed agent id', () => {
    expect(requiredSessionpageAgentId(' agent-1 ')).toBe('agent-1')
  })

  it('rejects a missing, blank or non-string id', () => {
    for (const value of ['', '  ', ...notStrings]) {
      expect(() => requiredSessionpageAgentId(value)).toThrow(new Error('Agent id 无效，无法解析任务会话'))
    }
  })
})

describe('requiredSessionpageFilePath', () => {
  it('returns the path as given, without trimming it', () => {
    expect(requiredSessionpageFilePath(' /tmp/a b.txt ')).toBe(' /tmp/a b.txt ')
    expect(requiredSessionpageFilePath('relative/file.md')).toBe('relative/file.md')
  })

  it('rejects a missing, blank or non-string path', () => {
    for (const value of ['', ' \t', ...notStrings]) {
      expect(() => requiredSessionpageFilePath(value)).toThrow(new Error('文件路径无效，无法打开任务文件'))
    }
  })
})
