#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
broker_test_dir=$(mktemp -d)
trap 'rm -rf "$broker_test_dir"' EXIT HUP INT TERM
# The host sources the cloud broker needs, without the App target's UI frameworks.
sources=$(find apps/mobile/ios/Host apps/mobile/ios/OwnerSession apps/mobile/ios/PushNotifications apps/mobile/ios/AccountClosure -name '*.swift' ! -name Package.swift ! -path '*Tests*' | xargs grep -L -E '^import (Capacitor|UIKit|UserNotifications|EventKit)')
# shellcheck disable=SC2086
xcrun swiftc -parse-as-library $sources apps/mobile/ios/HostBrokerTests/main.swift -o "$broker_test_dir/broker"
mkdir "$broker_test_dir/root"
"$broker_test_dir/broker" "$broker_test_dir/root"
