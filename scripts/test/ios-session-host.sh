#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
session_host_test_dir=$(mktemp -d)
trap 'rm -rf "$session_host_test_dir"' EXIT HUP INT TERM
xcrun swiftc apps/mobile/ios/Host/GuguIOSSessionHost.swift apps/mobile/ios/HostSessionHostTests/main.swift -o "$session_host_test_dir/session-host"
"$session_host_test_dir/session-host"
