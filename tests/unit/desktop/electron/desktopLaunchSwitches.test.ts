import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup(locked: boolean, packaged: boolean, env: NodeJS.ProcessEnv, features = '') {
  const commandLine = { appendSwitch: vi.fn(), getSwitchValue: vi.fn(() => features) }
  const globals = {
    app: { commandLine, isPackaged: packaged },
    isDevtoolsLocked: () => locked,
    devtoolsLockLogger: { warn: vi.fn() },
    pinDesktopPointerMedia: vi.fn(),
    process: { env },
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('configureDesktopLaunchSwitches(devtoolsLockLogger)')
  const end = source.indexOf('forwardWindowSeen()', start)
  if (start < 0 || end < 0) throw new Error('Missing Chromium startup switch configuration')
  const { outputText } = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/desktop-startup-environment.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const configureDesktopLaunchSwitches = runInNewContext(`${helperJs}\nexports.configureDesktopLaunchSwitches`, {
    process: globals.process, exports: {}, require: () => globals,
  })
  runInNewContext(outputText, { ...globals, configureDesktopLaunchSwitches })
  return { ...globals, commandLine }
}

describe('desktop launch switches', () => {
  const env = { GUGU_DEBUG_PORT: '9137', GUGU_FAKE_MICROPHONE_FILE: ' /recording.wav ' }

  it('keeps debugging and fake media disabled in a locked package', () => {
    const f = setup(true, true, env)
    expect(f.devtoolsLockLogger.warn).toHaveBeenCalledExactlyOnceWith({ port: '9137' }, expect.stringContaining('GUGU_DEBUG_PORT'))
    expect(f.commandLine.appendSwitch.mock.calls).toEqual([
      ['enable-features', 'DocumentPolicyIncludeJSCallStacksInCrashReports'], ['disable-renderer-accessibility'],
    ])
    expect(f.pinDesktopPointerMedia).toHaveBeenCalledExactlyOnceWith(f.commandLine)
  })

  it('sets opt-in debug and test media switches before the shared native switches in development', () => {
    const f = setup(false, false, env)
    expect(f.devtoolsLockLogger.warn).not.toHaveBeenCalled()
    expect(f.commandLine.appendSwitch.mock.calls).toEqual([
      ['enable-features', 'DocumentPolicyIncludeJSCallStacksInCrashReports'],
      ['remote-debugging-port', '9137'], ['use-fake-device-for-media-stream'],
      ['use-file-for-fake-audio-capture', '/recording.wav'], ['disable-features', 'AudioServiceSandbox'],
      ['disable-renderer-accessibility'],
    ])
    expect(f.commandLine.appendSwitch.mock.invocationCallOrder[4]).toBeLessThan(f.pinDesktopPointerMedia.mock.invocationCallOrder[0])
    expect(f.pinDesktopPointerMedia.mock.invocationCallOrder[0]).toBeLessThan(f.commandLine.appendSwitch.mock.invocationCallOrder[5])
  })

  it('preserves other enabled features and does not duplicate the stack-collection feature', () => {
    const f = setup(true, true, {}, 'ExistingFeature,DocumentPolicyIncludeJSCallStacksInCrashReports')
    expect(f.commandLine.appendSwitch).toHaveBeenCalledWith('enable-features', 'ExistingFeature,DocumentPolicyIncludeJSCallStacksInCrashReports')
  })
})
