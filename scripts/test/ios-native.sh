#!/bin/bash
# Compiles and runs the iOS native test entries (apps/mobile/ios/*Tests) and the Swift package tests on macOS.
# Every entry directory must appear in the table below (`Dir:Name` is the one program Dir/Name.swift; plain `Dir` is
# its other files), either with how to build and run it or with `skip` and the
# reason, so a new entry cannot go unrun silently. Usage: scripts/test/ios-native.sh [entry ...] (default: all).
# Entries that read the packaged runtime need apps/mobile/ios/App/App/HostRuntime/agent.js
# (node scripts/build/build-ios-agent.mjs).
set -euo pipefail
cd "$(dirname "$0")/../.."
ios=apps/mobile/ios
asset=$ios/App/App/HostRuntime/agent.js
# Not under /tmp, /var or /private: Foundation resolves those aliases differently before and after a directory exists,
# and the installation identity check compares resolved paths. The runner's temporary folder, or the home folder.
work=$(mktemp -d "${RUNNER_TEMP:-$HOME}/gugu-ios-native-XXXXXX")
trap 'rm -rf "$work"' EXIT HUP INT TERM

# Source sets. `host`: the native host sources without the App target's UI frameworks.
sources() {
  case "$1" in
    host) find $ios/Host $ios/OwnerSession $ios/PushNotifications $ios/AccountClosure -name '*.swift' ! -name Package.swift ! -path '*Tests*' \
            | xargs grep -L -E '^import (Capacitor|UIKit|UserNotifications|EventKit)' ;;
    file-save) echo $ios/FileSave/GuguSaveFileStore.swift ;;
    session-host) echo $ios/Host/GuguIOSSessionHost.swift ;;
    *) echo "unknown source set $1" >&2; return 1 ;;
  esac
}

# entry | source set (or skip) | arguments: @root a fresh directory, @out a file to write, @asset the packaged runtime
# | skip reason
table=$(cat <<'TABLE'
AccountClosureTests|host|@root
CalendarConnectionTests|skip||imports GuguPhoneCalendar (Swift package) and EventKit; covered by the PhoneCalendar package tests
FileSaveTests|file-save|
HostAdapterTests|host|@root
HostAttentionTests|host|
HostBindingTests|host|@root
HostBrokerPathTests|host|@root @asset
HostBrokerTests|host|@root
HostContinuationAccessTests|host|@asset @root
HostCreateCommandTests|host|@root
HostDeliveryTests|host|@root @asset
HostJournalRotationTests|host|@root
HostLeaseTests|host|@root
HostLifecycleTests|host|@asset @root
HostMessageBridgeTests|host|@root
HostModelHTTPTests|host|
HostOwnerAccessTests|host|@root
HostOwnerBoundaryTests|host|@root
HostOwnerRevocationBindingTests|host|@root
HostOwnerRevocationTests|host|@root
HostProvisionTests|host|@root
HostRealtimeTests|host|
HostRecoveryProcessTests|skip||needs a parent runner that SIGKILLs the prepare phase and reopens (see its README); not written yet
HostRetirementTests|host|@root
HostSchedulerTests|host|@root @asset
HostServiceTests|host|@root @asset
HostSessionHostTests|session-host|
HostSourceAccessTests|host|@root
HostSourceGuardTests|host|@root @asset
HostStateTests|host|@asset @root
HostTests|host|@asset
HostTests:PackagedRuntimeChecks|host|@root
HostTimelineTests|host|@asset @root @out
OwnerColdRetirementTests|host|
OwnerLocalExitRemoteTests|host|
OwnerLocalExitTests|host|
OwnerNativeRetirementTests|host|@root
OwnerRefreshAfterStopTests|host|
OwnerRetirementTests|host|
OwnerSessionBoundaryTests|host|
OwnerSessionTests|host|
OwnerSignOutCancellationTests|host|
PushRetirementTests|host|
PushTransportTests|host|
TABLE
)

listed=$(cut -d'|' -f1 <<< "$table" | cut -d: -f1 | sort -u)
present=$(cd $ios && ls -d *Tests | sort)
if [ "$listed" != "$present" ]; then
  echo "The entry table and $ios/*Tests differ:" >&2
  diff <(echo "$listed") <(echo "$present") >&2 || true
  exit 1
fi

wanted=" $* "
failed=()
while IFS='|' read -r entry set args reason; do
  [ $# -eq 0 ] || [[ "$wanted" == *" $entry "* ]] || continue
  if [ "$set" = skip ]; then echo "SKIP $entry: $reason"; continue; fi
  dir="$work/${entry/:/-}"; mkdir -p "$dir"
  if [[ "$entry" == *:* ]]; then files=("$ios/${entry%%:*}/${entry#*:}.swift")
  else
    files=()
    for file in "$ios/$entry"/*.swift; do
      grep -q "^$entry:$(basename "$file" .swift)|" <<< "$table" || files+=("$file")
    done
  fi
  # An entry with @main is compiled as a library; one with top-level code is not.
  mode=()
  if grep -q '^@main' "${files[@]}"; then mode=(-parse-as-library); fi
  argv=(); n=0
  for arg in $args; do
    case "$arg" in
      @root) n=$((n + 1)); mkdir -p "$dir/root$n"; argv+=("$dir/root$n") ;;
      @out) argv+=("$dir/out.json") ;;
      @asset) test -s "$asset" || { echo "$entry needs $asset (node scripts/build/build-ios-agent.mjs)" >&2; exit 1; }; argv+=("$PWD/$asset") ;;
      *) echo "unknown argument $arg for $entry" >&2; exit 1 ;;
    esac
  done
  start=$(date +%s)
  # shellcheck disable=SC2046
  if ! xcrun swiftc ${mode[@]+"${mode[@]}"} $(sources "$set") "${files[@]}" -o "$dir/test" > "$dir/compile.log" 2>&1; then
    echo "FAIL $entry: does not compile"; grep -m 5 'error:' "$dir/compile.log" || tail -5 "$dir/compile.log"; failed+=("$entry"); continue
  fi
  if (cd "$dir" && GUGU_OWNER_TEST_ROOT="$dir/owner" perl -e 'alarm 300; exec @ARGV' "$dir/test" ${argv[@]+"${argv[@]}"}) > "$dir/run.log" 2>&1; then
    echo "PASS $entry ($(( $(date +%s) - start ))s)"
  else
    echo "FAIL $entry: exit $?"; tail -20 "$dir/run.log"; failed+=("$entry")
  fi
done <<< "$table"

if [ $# -eq 0 ]; then
  for package in PhoneCalendar PushNotifications; do
    if swift test --package-path "$ios/$package" --scratch-path "$work/$package" > "$work/$package.log" 2>&1; then
      echo "PASS $package (swift test)"
    else
      echo "FAIL $package (swift test)"; tail -20 "$work/$package.log"; failed+=("$package")
    fi
  done
fi

if [ ${#failed[@]} -gt 0 ]; then echo "FAILED: ${failed[*]}"; exit 1; fi
echo "ALL PASS"
