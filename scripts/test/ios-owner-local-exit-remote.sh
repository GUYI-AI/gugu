#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
remote_test_dir=$(mktemp -d)
trap 'rm -rf "$remote_test_dir"' EXIT HUP INT TERM
xcrun swiftc -parse-as-library \
  apps/mobile/ios/Host/GuguHostContracts.swift \
  apps/mobile/ios/Host/GuguIOSHostAdapterContracts.swift \
  apps/mobile/ios/OwnerSession/GuguIOSOwnerRetirementStore.swift \
  apps/mobile/ios/OwnerSession/GuguIOSOwnerSession.swift \
  apps/mobile/ios/OwnerSession/GuguIOSBackendConfiguration.swift \
  apps/mobile/ios/OwnerSession/GuguIOSPushTransport.swift \
  apps/mobile/ios/OwnerSession/GuguIOSPushRetirement.swift \
  apps/mobile/ios/PushNotifications/Sources/GuguPushNotifications/GuguPushTypes.swift \
  apps/mobile/ios/PushNotifications/Sources/GuguPushNotifications/GuguPushClient.swift \
  apps/mobile/ios/PushNotifications/Sources/GuguPushNotifications/GuguPushRPCProvider.swift \
  apps/mobile/ios/OwnerLocalExitRemoteTests/Checks.swift -o "$remote_test_dir/remote-exit"
GUGU_OWNER_TEST_ROOT="$remote_test_dir/state" "$remote_test_dir/remote-exit"
