import { app } from 'electron'
import { stripEmbeddedBrowserTokens } from './browser-user-agent'
import { screenOf } from '../../../../../shared/device-kind'

// Run before any browser context/window is created. CDP navigation can start
// before Electron's first navigation commits and bypass its per-page UA override;
// Chromium then uses this application fallback even when Session.getUserAgent()
// and WebContents.getUserAgent() both report a clean UA.
if (screenOf() === 'here') {
  app.userAgentFallback = stripEmbeddedBrowserTokens(app.userAgentFallback, app.getName())
}
