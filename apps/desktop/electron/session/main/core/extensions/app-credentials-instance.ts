import { egress } from '@gugu/core/shared/egress';
import { appsService } from '@main/core/extensions/extensions-root';
import { githubDefaultCredential } from '@main/core/github/accounts/github-token-vault-instance';
import { hostPasswordVault } from '@main/core/password-vault/host-password-vault';
import { createAppCredentials } from './app-credentials';
import { invokeInEmbedder } from './extension-bridge-relay';
import { APP_CHOOSE_CREDENTIAL_METHOD } from '@shared/extensions/host-actions';

export const appCredentials = createAppCredentials({
  declarations: (appId) => appsService().get(appId).manifest.permissions?.credentials ?? [],
  grantedHosts: (appId) => appsService().grantedHosts(appId),
  picked: (appId, site) => appsService().credentialChoice(appId, site),
  pick: (appId, site, credentialId) => appsService().setCredentialChoice(appId, site, credentialId),
  saved: (site) => hostPasswordVault.list(site),
  secret: (credentialId) => hostPasswordVault.secret(credentialId),
  save: (input) => hostPasswordVault.save(input),
  ask: (page, ask) => invokeInEmbedder(page.embedderId, APP_CHOOSE_CREDENTIAL_METHOD, ask).then(() => undefined),
  connectorDefault: githubDefaultCredential,
  fetch: (url, init) => egress.fetch(url, init),
});
