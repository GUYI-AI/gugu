#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
attention_test_dir=$(mktemp -d)
trap 'rm -rf "$attention_test_dir"' EXIT HUP INT TERM
# The host sources a backend store needs, without the App target's UI frameworks.
sources=$(find apps/mobile/ios/Host apps/mobile/ios/OwnerSession apps/mobile/ios/PushNotifications apps/mobile/ios/AccountClosure -name '*.swift' ! -name Package.swift ! -path '*Tests*' | xargs grep -L -E '^import (Capacitor|UIKit|UserNotifications|EventKit)')
# shellcheck disable=SC2086
xcrun swiftc $sources apps/mobile/ios/HostAttentionTests/main.swift -o "$attention_test_dir/attention"
"$attention_test_dir/attention"
# The adapter lets the bell's read through to the backend (sessions.attentionEvents is a read, not a receipt-kept mutation).
# shellcheck disable=SC2086
xcrun swiftc -parse-as-library $sources apps/mobile/ios/HostAdapterTests/main.swift -o "$attention_test_dir/adapter"
mkdir "$attention_test_dir/adapter-root"
"$attention_test_dir/adapter" "$attention_test_dir/adapter-root"
