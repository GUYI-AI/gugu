// The same rule as linkScheme.mjs tierSuffix, written out: the arm64 packaging container gets scripts/ without packages/.
function nameSuffix(channel, region) {
  return (region ? `-${region}` : '') + (channel === 'stable' ? '' : `-${channel}`)
}

/** Windows Task Scheduler handles supervised restarts. A foreground run follows the installed channel shim. */
export function windowsLauncher(version, channel, region = '') {
  const suffix = nameSuffix(channel, region)
  if (!/^[0-9][0-9A-Za-z.-]{0,63}$/.test(version) || !/^[a-z][a-z0-9-]*$/.test(channel)) throw new Error('Invalid package identity')
  return String.raw`@echo off
setlocal DisableDelayedExpansion
for %%I in ("%~dp0..") do set "ROOT=%%~fI"
set "GUGU_TASK_HOST_APP_PATH=%ROOT%\app"
set "GUGU_TASK_HOST_VERSION=${version}"
set "GUGU_TASK_HOST_PACKAGED=0"
if not defined GUGU_SERVER_HOME set "GUGU_SERVER_HOME=%USERPROFILE%\.gugu-server${suffix}"
if "%~1"=="" goto run
if "%~1"=="run" goto run
"%ROOT%\node\node.exe" "%ROOT%\app\dist-electron\server.js" %*
exit /b %errorlevel%
:run
"%ROOT%\node\node.exe" --require "%ROOT%\app\dist-electron\server-boot.cjs" "%ROOT%\app\dist-electron\server.js" run
if not "%errorlevel%"=="75" exit /b %errorlevel%
if "%GUGU_SERVER_SUPERVISED%"=="windows-task" exit /b 75
if exist "%GUGU_SERVER_HOME%\data\stopped" exit /b 0
rem Chain without CALL so the foreground window follows current without growing the batch stack.
"%GUGU_SERVER_HOME%\bin\gugu-server${suffix}.cmd" run
`.replaceAll('\n', '\r\n')
}

/** The run preloader is shipped verbatim and runs in the same PID before any application module. */
export function serverLauncher(version, channel, region = '') {
  const suffix = nameSuffix(channel, region)
  return `#!/bin/sh
set -e
self="$0"
while [ -L "$self" ]; do
  target="$(readlink "$self")"
  case "$target" in /*) self="$target" ;; *) self="$(dirname "$self")/$target" ;; esac
done
dir="$(cd "$(dirname "$self")/.." && pwd -P)"
export GUGU_TASK_HOST_APP_PATH="$dir/app"
export GUGU_TASK_HOST_VERSION="${version}"
export GUGU_TASK_HOST_PACKAGED=0
case "$(uname -s)" in
  Linux) export MALLOC_MMAP_THRESHOLD_="\${MALLOC_MMAP_THRESHOLD_-16384}" ;;
  Darwin)
    if boot_id=$(/usr/sbin/sysctl -n kern.bootsessionuuid 2>/dev/null) && [ -n "$boot_id" ]; then
      export GUGU_SERVER_BOOT_ID="$boot_id"
    else
      unset GUGU_SERVER_BOOT_ID
      printf '%s\\n' '[server] Could not read boot identity; retaining locks conservatively.' >&2
    fi
    ;;
esac
if [ "\${1:-run}" = run ]; then
  if [ -z "\${GUGU_SERVER_HOME:-}" ]; then
    parent="$(dirname "$dir")"
    if [ "$(basename "$parent")" = versions ] && [ -f "$parent/../channel" ]; then
      GUGU_SERVER_HOME="$(cd "$parent/.." && pwd -P)"
    else
      GUGU_SERVER_HOME="$HOME/.gugu-server${suffix}"
    fi
    export GUGU_SERVER_HOME
  fi
  [ "$#" -gt 0 ] || set -- run
  exec "$dir/node/bin/node" --require "$dir/app/dist-electron/server-boot.cjs" "$dir/app/dist-electron/server.js" "$@"
fi
exec "$dir/node/bin/node" "$dir/app/dist-electron/server.js" "$@"
`
}
