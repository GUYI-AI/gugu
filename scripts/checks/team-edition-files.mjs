#!/usr/bin/env node

// @@@organization-edition - The organization edition is not part of this repository. This fails when one of its files is tracked here, which is
// what a branch started before it was removed brings back when it is merged.
//
// The rules are paths, so that "team" features of the product (expert team, preset teams) are never matched.
// scripts/edition/shell-references.mjs is the companion check for product code that names the edition's symbols.

import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const TEAM_EDITION_PATHS = [
  // Where an edition is kept or mounted.
  /^enterprise\//,
  /^apps\/desktop\/edition-(team|private)\//,
  // Where the organization edition lived inside the product.
  /^apps\/desktop\/src\/features\/team\//,
  /^apps\/desktop\/src\/session\/shared\/team\//,
  /^apps\/desktop\/(electron|shared)\/team-[^/]*$/,
  /^apps\/desktop\/electron\/mcp\/gugu-team-tools\.ts$/,
  /^apps\/desktop\/src\/i18n\/locales\/[^/]+\/accountMigration\.ts$/,
  /^packages\/session-core\/src\/session-record\/team-credits\.ts$/,
  // Its tests.
  /^apps\/desktop\/src\/session\/renderer\/tests\/browser\/team-[^/]*$/,
  /^tests\/fixtures\/teamEdition\.ts$/,
  /^tests\/unit\/account-(identity-migration-error|migration-dialog|migration-remote-stop)\.test\.tsx?$/,
  /^tests\/unit\/desktop\/electron\/team(IssueIntents|ModelFunding|PaymentCheckout|PaymentHost|PaymentWindow|TopupRecovery)\.test\.ts$/,
  /^tests\/unit\/desktop\/components\/(TeamChoiceList|TeamTopupDialog|ContactsTeammates|MemberPickerColleagues)\.test\.tsx$/,
  /^tests\/unit\/desktop\/lib\/teamInvitationInbox\.test\.ts$/,
  /^tests\/unit\/desktop\/mcp\/guguTeamReadTools\.test\.ts$/,
  /^tests\/unit\/desktop\/team(Api|DisableIntents|GoogleProof|InvitationDelivery|InvitationRegion|Realtime|RealtimeClient|RealtimeHttp|RealtimePublish|RpcSchema|RuntimeCapability|TopupCheckout)\.test\.ts$/,
]

/**
 * @param {string[]} paths repository-relative paths
 * @returns {string[]} the ones that belong to the organization edition
 */
export function findTeamEditionFiles(paths) {
  return paths.filter((path) => TEAM_EDITION_PATHS.some((rule) => rule.test(path)))
}

function main() {
  const root = fileURLToPath(new URL('../../', import.meta.url))
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0')
    .filter(Boolean)
  // An empty list would pass without having looked at anything.
  if (tracked.length === 0) {
    console.error('::error::git ls-files returned nothing, so no file was checked')
    process.exit(1)
  }
  const found = findTeamEditionFiles(tracked)
  console.log(`team-edition-files: scanned=${tracked.length} found=${found.length}`)
  if (found.length === 0) return
  for (const path of found) console.error(`::error file=${path}::${path} belongs to the organization edition and cannot be added to this repository`)
  process.exit(1)
}

const entry = process.argv[1]
if (entry && fileURLToPath(import.meta.url) === resolve(entry)) main()
