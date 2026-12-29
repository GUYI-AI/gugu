import { egress } from '@gugu/core/shared/egress';
import { appsService } from '@main/core/apps/apps-root';
import { defaultAppGitHubCredential, hostPasswordVault } from '../session-extension-services';
import { createAppCredentials } from './app-credentials';
import { invokeInEmbedder } from './app-bridge-relay';
import { APP_CHOOSE_CREDENTIAL_METHOD } from '@shared/extensions/host-actions';

export const appCredentials = createAppCredentials({
  declarations: (appId) => appsService().get(appId).manifest.permissions?.credentials ?? [],
  grantedHosts: (appId) => appsService().grantedHosts(appId),
  picked: (appId, site) => appsService().credentialChoice(appId, site),
  pick: (appId, site, credentialId) => appsService().setCredentialChoice(appId, site, credentialId),
  saved: (site) => hostPasswordVault.list(site),
  secret: (credentialId, site) => hostPasswordVault.secret(credentialId, site),
  save: (input) => hostPasswordVault.save(input),
  ask: (page, ask) => invokeInEmbedder(page.embedderId, APP_CHOOSE_CREDENTIAL_METHOD, ask).then(() => undefined),
  connectorDefault: defaultAppGitHubCredential,
  fetch: (url, init) => egress.fetch(url, init),
});
