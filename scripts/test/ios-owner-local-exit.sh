#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
owner_test_dir=$(mktemp -d)
trap 'rm -rf "$owner_test_dir"' EXIT HUP INT TERM
xcrun swiftc apps/mobile/ios/Host/GuguHostContracts.swift \
  apps/mobile/ios/Host/GuguIOSHostAdapterContracts.swift \
  apps/mobile/ios/OwnerSession/GuguIOSOwnerRetirementStore.swift \
  apps/mobile/ios/OwnerSession/GuguIOSOwnerSession.swift \
  apps/mobile/ios/OwnerLocalExitTests/main.swift -o "$owner_test_dir/local-exit"
GUGU_OWNER_TEST_ROOT="$owner_test_dir/state" "$owner_test_dir/local-exit"
