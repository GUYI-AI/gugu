import { isDeepStrictEqual } from 'node:util'

type Parsed = ReturnType<typeof JSON.parse>

const WORKFLOW = '.github/workflows/ci-mac-unit.yml'
const SHARDS_OUTPUT = '${{ fromJSON(needs.route.outputs.shards) }}'
const ROUTE_MATRIX_END = [
  "const count = Number(process.env.SHARDS);",
  "if (!Number.isSafeInteger(count) || count < 1 || count > 16) throw new Error('Expected 1 to 16 unit shards');",
  "const shards = Array.from({ length: count }, (_, index) => index + 1);",
  "fs.appendFileSync(process.env.GITHUB_OUTPUT, 'shards=' + JSON.stringify(shards) + '\\n');",
  'NODE',
].join('\n')

// Resolve just the pinned macOS unit workflow's bounded matrix. The caller's literal
// count is the same value the hosted route uses before any self-hosted job can start.
export function macUnitShardCount(
  path: string, workflow: Parsed, jobId: string, callerJob?: Parsed
): number | undefined {
  if (path !== WORKFLOW || jobId !== 'unit') return undefined
  const route = workflow.jobs?.route
  const unit = workflow.jobs?.unit
  const select = route?.steps?.[0]
  const count = callerJob?.with?.shards
  if (!Number.isSafeInteger(count) || count < 1 || count > 16
    || !isDeepStrictEqual(unit?.strategy?.matrix, { shard: SHARDS_OUTPUT })
    || unit?.needs !== 'route'
    || route?.['runs-on'] !== 'ubuntu-24.04'
    || route?.outputs?.shards !== '${{ steps.select.outputs.shards }}'
    || route?.steps?.length !== 1 || select?.id !== 'select'
    || select?.env?.SHARDS !== '${{ inputs.shards }}'
    || typeof select?.run !== 'string' || !select.run.trimEnd().endsWith(ROUTE_MATRIX_END)) {
    throw new Error('macOS unit workflow requires the verified route and a literal 1 to 16 shard count')
  }
  return count
}

export function macUnitShardAssignments(count: number): { shard: number }[] {
  return Array.from({ length: count }, (_, index) => ({ shard: index + 1 }))
}
