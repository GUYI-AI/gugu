import { beforeEach } from 'vitest'
import { INSTALLATION_CAPABILITIES, resetInstallationCapabilitiesForTest } from '@gugu/core/cloud/optionalServices'

// @@@official-installation - tests run against the official installation unless they say otherwise: each test starts with
// capabilities() already answered with every capability. A test of a community installation calls
// resetInstallationCapabilitiesForTest with the answer it needs.
const official = () => resetInstallationCapabilitiesForTest({ release: '20261215190000', capabilities: new Set([...INSTALLATION_CAPABILITIES, 'team_org']) })
official()
beforeEach(official)
