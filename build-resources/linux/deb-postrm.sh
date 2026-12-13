#!/bin/bash
# @@@q1229-deb-postrm - dpkg also runs postrm with "upgrade"; the stock after-remove.tpl then drops /usr/bin and
# unloads the profile until the new postinst restores them. Only a real removal undoes what postinst did.
set -e

EXECUTABLE='${executable}'

case "$1" in
  remove|purge) ;;
  *) exit 0 ;;
esac

if type update-alternatives >/dev/null 2>&1; then
  update-alternatives --remove "$EXECUTABLE" '/opt/${sanitizedProductName}/${executable}'
else
  rm -f "/usr/bin/$EXECUTABLE"
fi

PROFILE_TARGET="/etc/apparmor.d/$EXECUTABLE"
if [ -f "$PROFILE_TARGET" ]; then
  if ! { [ -x /usr/bin/ischroot ] && /usr/bin/ischroot; } && hash apparmor_parser 2>/dev/null; then
    apparmor_parser --remove "$PROFILE_TARGET" || true
  fi
  rm -f "$PROFILE_TARGET"
fi
