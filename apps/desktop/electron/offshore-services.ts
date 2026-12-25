import { app } from 'electron'
import { CN_BUILD } from '@gugu/core/shared/region'

// Windows and Linux fetch spelling dictionaries from Google's CDN, which mainland China cannot reach.
// macOS uses the system checker and downloads nothing.
if (CN_BUILD && process.platform !== 'darwin') {
  app.on('session-created', (session) => session.setSpellCheckerEnabled(false))
}
