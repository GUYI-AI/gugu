#!/usr/bin/env bash
set -euo pipefail

if [[ -z ${ImageVersion:-} ]]; then
  echo 'Installed dependency cache unavailable without a hosted image version; using the pnpm store'
  exit 0
fi

# Hash only tracked inputs, so actions' own downloaded tools and package manifests cannot enter the key.
inputs=$(git ls-files -z -- \
  ':(glob)**/package.json' ':(glob)**/package-lock.json' ':(glob)**/npm-shrinkwrap.json' \
  ':(glob)**/.npmrc' ':(glob)**/pnpm-workspace.yaml' ':(glob)**/pnpm-lock.yaml' \
  ':(glob)**/.pnpmfile.*' ':(glob)**/pnpmfile.*' ':(glob)**/*.patch' \
  .node-version .github/actions/setup-community .github/actions/setup-vendor-node \
  scripts/build/ensure-electron-binary.mjs scripts/build/install-vendor-node-deps.mjs \
  scripts/build/sqlite-payload-integrity.mjs scripts/build/vendor-build-pins.json \
  | xargs -0 sha256sum -- | sha256sum)
runtime=$(node -p '[process.platform, process.arch, process.versions.node].join("-")')
printf 'key=source-node-modules-v1-%s-%s-%s-%s\n' "$runtime" "$ImageVersion" "$(pnpm --version)" "${inputs%% *}" >> "$GITHUB_OUTPUT"
