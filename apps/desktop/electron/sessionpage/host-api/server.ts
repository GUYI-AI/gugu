// Root server/** (gugu-server CLIs, device link, ssh) reaches the session backend only through this file; the shim and the App background host have server-shim.ts and server-extension-background.ts.
export { assertCredentialWebsite } from '../../session/main/core/browser/credential-website'
export { quoteShellArg } from '../../session/main/utils/shellEscape'
