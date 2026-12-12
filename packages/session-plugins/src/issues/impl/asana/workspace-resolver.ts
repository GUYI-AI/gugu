import { err, ok, type Result } from '@gugu/session-shared';
import { toIntegrationError } from '../../../integrations/helpers/error';
import { asanaGet, USER_OPT_FIELDS } from '../../../integrations/impl/asana/client';
import type {
  AsanaCredentials,
  AsanaUser,
  AsanaWorkspace,
} from '../../../integrations/impl/asana/types';
import type { IntegrationError } from '../../../integrations/types';

export async function resolveAsanaWorkspace(
  credentials: AsanaCredentials
): Promise<Result<AsanaWorkspace, IntegrationError>> {
  try {
    const response = await asanaGet<AsanaUser>(credentials, '/users/me', {
      opt_fields: USER_OPT_FIELDS,
    });

    const workspaceGid = response.data?.workspaces?.[0]?.gid;
    if (!workspaceGid) {
      return err({
        type: 'generic',
        message: 'No Asana workspace available for this account.',
      });
    }
    return ok({ gid: workspaceGid });
  } catch (error) {
    return err(toIntegrationError(error, 'Asana'));
  }
}
