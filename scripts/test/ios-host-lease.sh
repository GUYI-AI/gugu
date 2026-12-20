#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
lease_test_dir=$(mktemp -d)
trap 'rm -rf "$lease_test_dir"' EXIT HUP INT TERM
# The host sources the lease model and its recovery need, without the App target's UI frameworks.
sources=$(find apps/mobile/ios/Host apps/mobile/ios/OwnerSession apps/mobile/ios/PushNotifications apps/mobile/ios/AccountClosure -name '*.swift' ! -name Package.swift ! -path '*Tests*' | xargs grep -L -E '^import (Capacitor|UIKit|UserNotifications|EventKit)')
# shellcheck disable=SC2086
xcrun swiftc -parse-as-library $sources apps/mobile/ios/HostLeaseTests/main.swift -o "$lease_test_dir/lease"
mkdir "$lease_test_dir/root"
"$lease_test_dir/lease" "$lease_test_dir/root"
