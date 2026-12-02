import { egress } from '@gugu/core/shared/egress';
import { extensionsService } from '@main/core/extensions/extensions-root';
import { appCredentialVault, githubDefaultCredential } from '../session-extension-services';
import { createAppCredentials } from './app-credentials';
import { invokeInEmbedder } from './extension-bridge-relay';
import { EXTENSION_CHOOSE_CREDENTIAL_METHOD } from '@shared/extensions/host-actions';

export const appCredentials = createAppCredentials({
  declarations: (extensionId) => extensionsService().get(extensionId).manifest.permissions?.credentials ?? [],
  grantedHosts: (extensionId) => extensionsService().grantedHosts(extensionId),
  picked: (extensionId, site) => extensionsService().credentialChoice(extensionId, site),
  pick: (extensionId, site, credentialId) => extensionsService().setCredentialChoice(extensionId, site, credentialId),
  saved: (site) => appCredentialVault.list(site),
  secret: (credentialId) => appCredentialVault.secret(credentialId),
  save: (input) => appCredentialVault.save(input),
  ask: (page, ask) => invokeInEmbedder(page.embedderId, EXTENSION_CHOOSE_CREDENTIAL_METHOD, ask).then(() => undefined),
  connectorDefault: githubDefaultCredential,
  fetch: (url, init) => egress.fetch(url, init),
});
