// The product shell must not know the edition that left it. Lists what still names it outside the edition
// directories: `node scripts/edition/shell-references.mjs`. "Expert team" is another feature and is not matched.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const SHIPPED = /^(apps\/(desktop|mobile)|packages)\/.*\.(ts|tsx|mts|mjs|js|css|json|swift|kt)$/
const SKIPPED = /^apps\/desktop\/edition-team\/|\.test\.|\/tests\/|\/fixtures\//
// Another product's plan name, the columns of "expert team", and two reason codes that transcripts already hold.
const UNRELATED = /[Ee]xpert|team_member_ids|team_lead_id|MiMo Token Plan|`ttp-`|'team-(credits-exhausted|monthly-cap-reached)'/
const NAMES = [
  /features\/team\b|shared\/team\b|\bedition-team\b/,
  /\bteam-(rpc|topup|billing|payment|model-funding|issue-intents|account|invitation|realtime|credits)\b/,
  /\b(use|open|is|has)Team[A-Z]\w*|\bTeam(Access|Account|Api|Auth|Billing|Credit|Dialog|Invit|Member|Page|Panel|Provider|Seat|Session|Topup|Usage)\w*/,
  /\bteam(Invitation|Payment|Credits|MonthlyCap)\w*/,
  /team_member(?!_ids)|team_org|team_credits|team_identity|team_access|cloud_team_api/,
  /\bgg-team|--team-|['"]team:|ns:\s*['"]team['"]|kind\s*[!=]==?\s*['"]team['"]|团队版|团队积分/,
]
const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n')
export const found = files.filter((file) => SHIPPED.test(file) && !SKIPPED.test(file)).flatMap((file) =>
  readFileSync(root + file, 'utf8').split('\n').flatMap((line, index) =>
    !UNRELATED.test(line) && NAMES.some((name) => name.test(line)) ? [`${file}:${index + 1}: ${line.trim().slice(0, 120)}`] : []))

if (found.length) {
  console.error(`The product shell still names a moved edition (${found.length} lines):\n${found.join('\n')}`)
  process.exitCode = 1
}
