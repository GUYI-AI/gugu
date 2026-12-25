import { describe, expect, it } from 'vitest'

// @ts-expect-error -- the guard is a .mjs script without type declarations; only its pure function is imported.
import { findTeamEditionFiles } from '../../../scripts/checks/team-edition-files.mjs'

describe('the organization edition file guard', () => {
  it('refuses the edition wherever it has been kept', () => {
    const paths = [
      'enterprise/edition/main.ts',
      'apps/desktop/edition-team/ui/TeamPanel.tsx',
      'apps/desktop/edition-private/renderer.ts',
      'apps/desktop/src/features/team/TeamPanel.tsx',
      'apps/desktop/src/session/shared/team/api.ts',
      'apps/desktop/electron/team-model-funding.ts',
      'apps/desktop/electron/mcp/gugu-team-tools.ts',
      'apps/desktop/shared/team-realtime.ts',
      'apps/desktop/src/i18n/locales/zh-CN/accountMigration.ts',
      'packages/session-core/src/session-record/team-credits.ts',
      'apps/desktop/src/session/renderer/tests/browser/team-topup.test.tsx',
      'tests/fixtures/teamEdition.ts',
      'tests/unit/account-migration-dialog.test.tsx',
      'tests/unit/desktop/electron/teamPaymentHost.test.ts',
      'tests/unit/desktop/components/TeamTopupDialog.test.tsx',
      'tests/unit/desktop/teamApi.test.ts',
    ]
    expect(findTeamEditionFiles(paths)).toEqual(paths)
  })

  it('leaves the product\'s own team features and edition seam alone', () => {
    expect(findTeamEditionFiles([
      'apps/desktop/src/session/renderer/features/sessions/expert-team-members.ts',
      'apps/desktop/src/lib/teamProvisionSaga.ts',
      'apps/desktop/src/lib/presetTeams.ts',
      'apps/desktop/src/assets/team-banners/flora.webp',
      'apps/desktop/edition/main.ts',
      'apps/desktop/edition-api/index.ts',
      'apps/desktop/electron/account-identity-migration-pause.ts',
      'packages/session-plugins/src/integrations/impl/enterprise-mail/index.ts',
      'scripts/imagegen/inputs/team-templates/claude.png',
      'tests/unit/desktop/teamIdentityTaskFunding.test.ts',
      'tests/unit/desktop/lib/teamRejoin.test.ts',
      'tests/unit/desktop/lib/accountIdentityMigration.test.ts',
    ])).toEqual([])
  })
})
