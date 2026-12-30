import { describe, expect, it } from 'vitest'
import { quitCaller } from '../../../../apps/desktop/electron/quit-caller'

// Both shapes are what Electron gave inside `before-quit` (45.3, Linux), with the paths of an installed app.
describe('quitCaller', () => {
  it('names the code that called app.quit, without where the app is installed', () => {
    expect(quitCaller([
      'Error',
      '    at App.<anonymous> (/home/ann/Gugu Beta/resources/app.asar/dist-electron/main.js:3:77)',
      '    at App.emit (node:events:514:28)',
      '    at Timeout.somebodyQuits [as _onTimeout] (/home/ann/Gugu Beta/resources/app.asar/dist-electron/main.js:7:34)',
      '    at listOnTimeout (node:internal/timers:685:17)',
      '    at C:\\Users\\Ann\\AppData\\app.asar\\dist-electron\\main.js:9:95',
      '    at process.processTimers (node:internal/timers:618:7)',
    ].join('\n'))).toBe('Timeout.somebodyQuits [as _onTimeout] (main.js:7:34) < main.js:9:95')
  })

  it('says so when no code of the app asked: the native Quit item and a signal reach the listener on an empty stack', () => {
    expect(quitCaller('Error\n    at App.<anonymous> (file:///opt/gugu/main.js:3:77)\n    at App.emit (node:events:514:28)'))
      .toBe('no code of the app asked: ⌘Q / the app menu\'s Quit, a signal, the debugging port or the session ending')
  })
})
