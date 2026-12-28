import { isDeepStrictEqual } from 'node:util'

type Parsed = ReturnType<typeof JSON.parse>

// Paths whose change makes a pull request run the full non-browser checks (`full=true`): CI, toolchain, dependencies,
// native code (Swift helper, Go media), repository scripts and their tests (the tooling project), test
// configuration and the e2e specs.
// Other source PRs run Source checks and the unit shards only.
// The classifier below embeds this list verbatim, and fullRunDue() reads it, so the two cannot drift.
export const FULL_RUN_PATTERNS: readonly string[] = [
  '.github/*', '.node-version', '.npmrc', 'package.json', '*/package.json', '*/package-lock.json',
  'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'patches/*', 'apps/desktop/native/*', 'scripts/*', 'tests/unit/scripts/*',
  'vitest.config.ts', 'playwright.config.mts', 'tests/e2e/*',
]

// Paths that run the session database tests (`db=true`): a database test, the schema and its migrations. The classifier
// also sets db for any changed file that imports the main database (`@main/db/`), and whenever `full` is true. The
// classifier embeds this list verbatim (a test holds them equal).
export const DB_RUN_PATTERNS: readonly string[] = [
  '*.db.test.ts', 'apps/desktop/electron/session/drizzle/*', 'apps/desktop/electron/session/drizzle.config.ts',
  'apps/desktop/electron/session/main/db/*', 'apps/desktop/electron/migrations/*', 'apps/desktop/electron/session/main/migrations/*',
]

// Paths that run the client/community database contracts (`contract=true`): the community client, its pinned
// backend and the contract tests. The classifier also sets contract for any changed file calling the community
// backend (`.rpc('…')` or `.from('…')`), and whenever `full` is true. Embedded verbatim like DB_RUN_PATTERNS.
export const CONTRACT_RUN_PATTERNS: readonly string[] = [
  'packages/core/src/*', '.github/community-backend.json', 'tests/contract/*',
]

// The only permitted conditional-test classifier: exact command, job and allowed environment.
// Output names alone cannot prove new source/spec files will actually execute.
export const DOCS_CLASSIFIER_RUN = [
  "build=true",
  "desktop_mac=true",
  "desktop_linux=true",
  "android=true",
  "tests=true",
  "full=true",
  "browser=false",
  "if [ \"$EVENT_NAME\" = workflow_dispatch ]; then browser=true; fi",
  "native=true",
  "ios_changed=false",
  "db=true",
  "contract=true",
  "# Preserve the approved exact same-repository integration full-validation window.",
  "if [ \"$EVENT_NAME\" = pull_request ] && {",
  "  [ \"$GITHUB_REPOSITORY\" != GUYI-AI/gugu ] ||",
  "    [ \"$PR_HEAD_REPOSITORY\" != \"$GITHUB_REPOSITORY\" ] ||",
  "    [ \"$PR_HEAD_REF\" != integration/beta-20261103 ]",
  "}; then",
  "  build=false",
  "  desktop_mac=false",
  "  desktop_linux=false",
  "  android=false",
  "  tests=false",
  "  full=false",
  "  native=false",
  "  db=false",
  "  contract=false",
  "  changed=$(git diff --name-only HEAD^1 HEAD)",
  "  # An empty/unavailable change list must never silently exempt a source PR.",
  "  test -n \"$changed\"",
  "  # One batched fetch of the changed files' both versions for mentions() below (a sparse checkout has no blobs).",
  "  git diff --numstat HEAD^1 HEAD > /dev/null 2>&1 || true",
  "  # Does the file, before or after this change, contain the pattern? (No pipe: grep -q must not cut a writer short.)",
  "  mentions() {",
  "    local content",
  "    content=$(git show \"HEAD:$1\" 2>/dev/null || true; git show \"HEAD^1:$1\" 2>/dev/null || true)",
  "    grep -Eq -- \"$2\" <<< \"$content\"",
  "  }",
  "  while IFS= read -r file; do",
  "    [ -n \"$file\" ] || continue",
  "    case \"$file\" in",
  "      # The App interface reference ships in the client and is checked against its source.",
  "      docs/guides/apps/*) ;;",
  "      *.md|docs/*) continue ;;",
  "    esac",
  "    tests=true",
  "    build=true",
  "    # CI, toolchain, dependency, native-code, script and test-configuration changes run the full non-browser checks.",
  "    case \"$file\" in",
  "      .github/*|.node-version|.npmrc|package.json|*/package.json|*/package-lock.json|pnpm-lock.yaml|pnpm-workspace.yaml|patches/*|apps/desktop/native/*|scripts/*|tests/unit/scripts/*|vitest.config.ts|playwright.config.mts|tests/e2e/*)",
  "        full=true",
  "        ;;",
  "    esac",
  "    # The session database tests run for a database test, the schema and its migrations, and any file using the main database.",
  "    case \"$file\" in",
  "      *.db.test.ts|apps/desktop/electron/session/drizzle/*|apps/desktop/electron/session/drizzle.config.ts|apps/desktop/electron/session/main/db/*|apps/desktop/electron/migrations/*|apps/desktop/electron/session/main/migrations/*)",
  "        db=true",
  "        ;;",
  "      *)",
  "        if mentions \"$file\" \"@main/db/\"; then db=true; fi",
  "        ;;",
  "    esac",
  "    # The community database contracts run for the community client, its pinned backend, the contract tests,",
  "    # and any file calling the community backend (a supabase rpc or a table read).",
  "    case \"$file\" in",
  "      packages/core/src/*|.github/community-backend.json|tests/contract/*)",
  "        contract=true",
  "        ;;",
  "      *)",
  "        if mentions \"$file\" \"\\\\.(rpc|from)\\\\([[:space:]]*['\\\"\\`]\"; then contract=true; fi",
  "        ;;",
  "    esac",
  "    case \"$file\" in",
  "      apps/mobile/ios/*|apps/mobile/runtime/*|scripts/test/ios*|scripts/build/build-ios-agent.mjs)",
  "        ios_changed=true",
  "        ;;",
  "    esac",
  "    # Mobile-only inputs still build the web renderer and Android, but no desktop app.",
  "    case \"$file\" in",
  "      apps/mobile/*|capacitor.config.ts|scripts/build/android-gradle-build.sh|scripts/build/phone-web-dir.mts)",
  "        android=true",
  "        continue",
  "        ;;",
  "    esac",
  "    desktop_linux=true",
  "    case \"$file\" in",
  "      .github/workflows/ci.yml|.github/actions/*|.node-version|.npmrc|package.json|*/package.json|pnpm-lock.yaml|pnpm-workspace.yaml|patches/*)",
  "        desktop_mac=true",
  "        android=true",
  "        ;;",
  "    esac",
  "    # Build the macOS helper and window controls when their sources or build scripts change.",
  "    case \"$file\" in",
  "      apps/desktop/native/mac-helper/*|apps/desktop/native/mac-window-controls/*|scripts/build/build-mac-native.mjs|scripts/build/build-mac-window-controls.mjs)",
  "        desktop_mac=true",
  "        native=true",
  "        ;;",
  "      apps/desktop/native/*|apps/desktop/session-tooling/node-deps/*)",
  "        desktop_mac=true",
  "        ;;",
  "    esac",
  "  done <<< \"$changed\"",
  "  # Other source PRs build nothing; packaging is checked on workflow_dispatch.",
  "  if [ \"$full\" != true ]; then",
  "    build=false",
  "    desktop_mac=false",
  "    desktop_linux=false",
  "    android=false",
  "  fi",
  "  # A full run runs the database and contract jobs too.",
  "  if [ \"$full\" = true ]; then",
  "    db=true",
  "    contract=true",
  "  fi",
  "fi",
  "# Route any due unit tests; the pinned Mac callee verifies admission. Source checks always run hosted.",
  "unit_hosted=$tests",
  "unit_mac=false",
  "ios=false",
  "runner=GitHub-hosted",
  "reason='Only same-repository PRs targeting dev or main can use mac1'",
  "mac_prs='not checked'",
  "queue_seconds='not checked'",
  "if [ \"$EVENT_NAME\" = pull_request ] &&",
  "   [ \"$GITHUB_REPOSITORY\" = GUYI-AI/gugu ] && [ \"$PR_HEAD_REPOSITORY\" = \"$GITHUB_REPOSITORY\" ] &&",
  "   { [ \"$PR_BASE_REF\" = dev ] || [ \"$PR_BASE_REF\" = main ]; }; then",
  "  # No hosted alternative: these wait for mac1 however busy it is.",
  "  ios=$ios_changed",
  "  if load=$(",
  "    set -o pipefail",
  "    api=\"repos/$GITHUB_REPOSITORY/actions\"",
  "    # A run whose only unfinished jobs wait for mac1 reports status queued, so both statuses count.",
  "    runs=$(for status in queued in_progress; do",
  "      gh api --paginate \"$api/workflows/ci.yml/runs?event=pull_request&status=$status&per_page=100\" \\",
  "        --jq '.workflow_runs[] | [.id, (if (.pull_requests | length) == 1 then .pull_requests[0].number else \"-\" end)] | @tsv' || exit 1",
  "    done) || exit 1",
  "    while IFS=$'\\t' read -r run pr; do",
  "      [ -n \"$run\" ] && [ \"$run\" != \"$GITHUB_RUN_ID\" ] || continue",
  "      # The hosted Route reserves the slot before the Mac jobs are created.",
  "      # Queued jobs can carry a placeholder started_at equal to created_at.",
  "      ages=$(gh api --paginate \"$api/runs/$run/jobs?per_page=100\" --jq '",
  "        def mac: .labels | index(\"gugu-ci\");",
  "        def route: .name == \"macOS unit tests / Route\";",
  "        .jobs as $jobs | .jobs[]",
  "        | select(((.status == \"queued\" or .status == \"in_progress\") and (mac or route))",
  "          or (route and .conclusion == \"success\" and all($jobs[]; mac | not)))",
  "        | if mac and .status == \"queued\" and (.started_at == null or .started_at == .created_at)",
  "          then (now | floor) - (.created_at | fromdateiso8601) else 0 end') || exit 1",
  "      [ -n \"$ages\" ] || continue",
  "      [ \"$pr\" != - ] || exit 1",
  "      while IFS= read -r age; do printf '%s %s\\n' \"$pr\" \"$age\"; done <<< \"$ages\"",
  "    done <<< \"$runs\" | awk '!seen[$1]++ { prs++ } $2 > oldest { oldest=$2 } END { print prs+0, oldest+0 }'",
  "  ); then",
  "    read -r mac_prs queue_seconds <<< \"$load\"",
  "    if [ \"$mac_prs\" -ge 2 ]; then",
  "      reason='At least 2 PRs are already using or waiting for mac1'",
  "    elif [ \"$queue_seconds\" -gt 60 ]; then",
  "      reason='A mac1 job has been queued for more than 60 seconds'",
  "    else",
  "      runner=mac1",
  "      reason='mac1 has capacity'",
  "      unit_hosted=false; unit_mac=$tests",
  "    fi",
  "  else",
  "    reason='Could not read mac1 pool load from the GitHub API'",
  "    mac_prs=unavailable",
  "    queue_seconds=unavailable",
  "  fi",
  "fi",
  "printf 'CI runner: %s. %s. Active mac1 PRs: %s. Longest mac1 wait (seconds): %s.\\n' \\",
  "  \"$runner\" \"$reason\" \"$mac_prs\" \"$queue_seconds\" | tee -a \"$GITHUB_STEP_SUMMARY\"",
  "{",
  "  echo \"build=$build\"",
  "  echo \"desktop-mac=$desktop_mac\"",
  "  echo \"desktop-linux=$desktop_linux\"",
  "  echo \"android=$android\"",
  "  echo \"tests=$tests\"",
  "  echo \"full=$full\"",
  "  echo \"browser=$browser\"",
  "  echo \"native=$native\"",
  "  echo \"ios=$ios\"",
  "  echo \"unit-hosted=$unit_hosted\"",
  "  echo \"unit-mac=$unit_mac\"",
  "  echo \"db=$db\"",
  "  echo \"contract=$contract\"",
  "} >> \"$GITHUB_OUTPUT\"",
  "echo \"::notice title=ci-job-outputs::build=$build desktop-mac=$desktop_mac desktop-linux=$desktop_linux android=$android tests=$tests full=$full browser=$browser native=$native ios=$ios unit-hosted=$unit_hosted unit-mac=$unit_mac db=$db contract=$contract\"",
].join("\n") + "\n"

const WORKFLOW_ENV = {
  "CI": true,
  "GUGU_SUPABASE_URL": "http://127.0.0.1:54321",
  "VITE_SUPABASE_URL": "http://127.0.0.1:54321",
  "GUGU_SUPABASE_ANON_KEY": "community-build-placeholder",
  "VITE_SUPABASE_ANON_KEY": "community-build-placeholder",
  "PLAYWRIGHT_IMAGE": "mcr.microsoft.com/playwright:v1.59.1-noble@sha256:b0ab6f3cb99aa7803adbc14d9027ec1785fc6e433b97e134e0f8fe61683b6b53"
}

const CLASSIFY_STEP = {
  "id": "classify",
  "env": {
    "GH_TOKEN": "${{ github.token }}",
    "EVENT_NAME": "${{ github.event_name }}",
    "PR_HEAD_REPOSITORY": "${{ github.event.pull_request.head.repo.full_name }}",
    "PR_HEAD_REF": "${{ github.event.pull_request.head.ref }}",
    "PR_BASE_REF": "${{ github.event.pull_request.base.ref }}"
  },
  "run": DOCS_CLASSIFIER_RUN
}

const CHANGES_JOB = {
  "name": "Detect changed areas",
  "runs-on": "ubuntu-24.04",
  "timeout-minutes": 5,
  "permissions": { "contents": "read", "actions": "read" },
  "outputs": {
    "build": "${{ steps.classify.outputs.build }}",
    "desktop-mac": "${{ steps.classify.outputs.desktop-mac }}",
    "desktop-linux": "${{ steps.classify.outputs.desktop-linux }}",
    "tests": "${{ steps.classify.outputs.tests }}",
    "android": "${{ steps.classify.outputs.android }}",
    "full": "${{ steps.classify.outputs.full }}",
    "browser": "${{ steps.classify.outputs.browser }}",
    "native": "${{ steps.classify.outputs.native }}",
    "ios": "${{ steps.classify.outputs.ios }}",
    "unit-hosted": "${{ steps.classify.outputs.unit-hosted }}",
    "unit-mac": "${{ steps.classify.outputs.unit-mac }}",
    "db": "${{ steps.classify.outputs.db }}",
    "contract": "${{ steps.classify.outputs.contract }}"
  },
  "steps": [
    {
      "if": "github.event_name == 'pull_request'",
      "uses": "actions/checkout@v4",
      "with": {
        "fetch-depth": 2,
        "sparse-checkout": ".github"
      }
    },
    CLASSIFY_STEP
  ]
}

export function hasVerifiedDocsClassifier(workflow: Parsed): boolean {
  return workflow?.defaults === undefined
    && isDeepStrictEqual(workflow.env, WORKFLOW_ENV)
    && isDeepStrictEqual(workflow.jobs?.changes, CHANGES_JOB)
}

// A job that runs the verified classifier itself instead of waiting for `changes`: its first step checks out the
// merge commit with its first parent, its second step is the exact classify step, and nothing at the job level can
// change what that step sees (no condition, container, services, shell defaults, or job env beyond GUGU_* scalars).
const SELF_CLASSIFY_CHECKOUT = { "uses": "actions/checkout@v4", "with": { "fetch-depth": 2 } }

export function selfClassifies(workflow: Parsed, job: Parsed): boolean {
  const env = job?.env ?? {}
  return hasVerifiedDocsClassifier(workflow)
    && job.if === undefined && job.container === undefined && job.services === undefined && job.defaults === undefined
    && env !== null && typeof env === 'object' && !Array.isArray(env)
    && Object.entries(env).every(([name, value]) => /^GUGU_[A-Z0-9_]+$/.test(name) && typeof value === 'string')
    && isDeepStrictEqual(job.steps?.[0], SELF_CLASSIFY_CHECKOUT)
    && isDeepStrictEqual(job.steps?.[1], CLASSIFY_STEP)
}

// Shell `case` globbing: `*` also matches `/`.
const pathPattern = (patterns: readonly string[]) => new RegExp(`^(?:${patterns
  .map((pattern) => pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*'))
  .join('|')})$`)
const FULL_RUN_PATH = pathPattern(FULL_RUN_PATTERNS)
const DB_RUN_PATH = pathPattern(DB_RUN_PATTERNS)
const CONTRACT_RUN_PATH = pathPattern(CONTRACT_RUN_PATTERNS)
const sourcePaths = (changedPaths: readonly string[]) =>
  changedPaths.filter((file) => file.startsWith('docs/guides/apps/') || (file !== '' && !file.endsWith('.md') && !file.startsWith('docs/')))

/** The verified classifier's `full` output for a pull request that changes `changedPaths`. */
export function fullRunDue(changedPaths: readonly string[]): boolean {
  return sourcePaths(changedPaths).some((file) => FULL_RUN_PATH.test(file))
}

/**
 * The classifier's `db` / `contract` output as far as the paths decide it. The classifier also turns them on from a
 * changed file's content, so this is a lower bound: it never says a job runs that the workflow skips.
 */
export function dbRunDue(changedPaths: readonly string[]): boolean {
  return fullRunDue(changedPaths) || sourcePaths(changedPaths).some((file) => DB_RUN_PATH.test(file))
}
export function contractRunDue(changedPaths: readonly string[]): boolean {
  return fullRunDue(changedPaths) || sourcePaths(changedPaths).some((file) => CONTRACT_RUN_PATH.test(file))
}
