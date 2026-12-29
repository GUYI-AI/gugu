// Root password-vault/** (beta host and login) reaches the session backend only through this file; browser-use.ts and beta-messages.ts take values from password-vault-log.ts and password-vault-asks.ts.
export { browserWebContentsRegistry } from '../../session/main/core/browser/browser-webcontents-registry'
export { passwordGrantSubjects, passwordRequestPresentation } from '../../session/main/core/sessions/password-beta-presentation'
export { windowWorkspaceRequest } from '../../session/main/core/apps/app-workspace-account'
