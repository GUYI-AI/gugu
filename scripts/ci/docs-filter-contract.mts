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
  "  changed=$(git diff --name-only HEAD^1 HEAD)",
  "  # An empty/unavailable change list must never silently exempt a source PR.",
  "  test -n \"$changed\"",
  "  while IFS= read -r file; do",
  "    [ -n \"$file\" ] || continue",
  "    case \"$file\" in",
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
  "    # The Swift mac helper and the script that compiles it also compile the helper in the Mac build.",
  "    case \"$file\" in",
  "      apps/desktop/native/mac-helper/*|scripts/build/build-mac-native.mjs)",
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
  "fi",
  "# Route source checks and any due unit tests; the pinned Mac callee verifies admission.",
  "policy_hosted=true",
  "policy_mac=false",
  "unit_hosted=$tests",
  "unit_mac=false",
  "if [ \"$EVENT_NAME\" = pull_request ] &&",
  "   [ \"$GITHUB_REPOSITORY\" = GUYI-AI/gugu ] && [ \"$PR_HEAD_REPOSITORY\" = \"$GITHUB_REPOSITORY\" ]; then",
  "  case \"$PR_BASE_REF\" in",
  "    dev|main) policy_hosted=false; policy_mac=true; unit_hosted=false; unit_mac=$tests ;;",
  "  esac",
  "fi",
  "{",
  "  echo \"build=$build\"",
  "  echo \"desktop-mac=$desktop_mac\"",
  "  echo \"desktop-linux=$desktop_linux\"",
  "  echo \"android=$android\"",
  "  echo \"tests=$tests\"",
  "  echo \"full=$full\"",
  "  echo \"browser=$browser\"",
  "  echo \"native=$native\"",
  "  echo \"unit-hosted=$unit_hosted\"",
  "  echo \"unit-mac=$unit_mac\"",
  "  echo \"policy-hosted=$policy_hosted\"",
  "  echo \"policy-mac=$policy_mac\"",
  "} >> \"$GITHUB_OUTPUT\"",
  "echo \"::notice title=ci-job-outputs::build=$build desktop-mac=$desktop_mac desktop-linux=$desktop_linux android=$android tests=$tests full=$full browser=$browser native=$native unit-hosted=$unit_hosted unit-mac=$unit_mac policy-hosted=$policy_hosted policy-mac=$policy_mac\"",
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
  "outputs": {
    "build": "${{ steps.classify.outputs.build }}",
    "desktop-mac": "${{ steps.classify.outputs.desktop-mac }}",
    "desktop-linux": "${{ steps.classify.outputs.desktop-linux }}",
    "tests": "${{ steps.classify.outputs.tests }}",
    "android": "${{ steps.classify.outputs.android }}",
    "full": "${{ steps.classify.outputs.full }}",
    "browser": "${{ steps.classify.outputs.browser }}",
    "native": "${{ steps.classify.outputs.native }}",
    "unit-hosted": "${{ steps.classify.outputs.unit-hosted }}",
    "unit-mac": "${{ steps.classify.outputs.unit-mac }}",
    "policy-hosted": "${{ steps.classify.outputs.policy-hosted }}",
    "policy-mac": "${{ steps.classify.outputs.policy-mac }}"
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
const FULL_RUN_PATH = new RegExp(`^(?:${FULL_RUN_PATTERNS
  .map((pattern) => pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*'))
  .join('|')})$`)

/** The verified classifier's `full` output for a pull request that changes `changedPaths`. */
export function fullRunDue(changedPaths: readonly string[]): boolean {
  return changedPaths.some((file) => file !== ''
    && !file.endsWith('.md') && !file.startsWith('docs/')
    && FULL_RUN_PATH.test(file))
}
