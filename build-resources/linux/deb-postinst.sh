#!/bin/bash
# @@@q1229-deb-postinst - replaces app-builder-lib's after-install.tpl, which (a) makes chrome-sandbox SUID when
# root's own `unshare --user` fails and (b) only echoes "Skipping" when the AppArmor profile does not parse, leaving
# a Gugu that starts without its sandbox. Here chrome-sandbox stays as packed (0755, no SUID), and on a kernel that
# restricts unprivileged user namespaces a profile that cannot load fails the install. Template values come from
# electron-builder (FpmTarget.js bashTemplateOptions), already single-quote escaped.
set -e

APP_DIR='/opt/${sanitizedProductName}'
EXECUTABLE='${executable}'

if type update-alternatives >/dev/null 2>&1; then
  update-alternatives --install "/usr/bin/$EXECUTABLE" "$EXECUTABLE" "$APP_DIR/$EXECUTABLE" 100
else
  ln -sf "$APP_DIR/$EXECUTABLE" "/usr/bin/$EXECUTABLE"
fi

if hash update-mime-database 2>/dev/null; then
  update-mime-database /usr/share/mime || true
fi
if hash update-desktop-database 2>/dev/null; then
  update-desktop-database /usr/share/applications || true
fi

# Only kernels with this switch (Ubuntu 23.10+, AppArmor 4) restrict user namespaces, and only they need — and can
# parse — the profile. Elsewhere (22.04, Debian 12) namespaces are open and an abi/4.0 file would break apparmor.service.
if [ -e /proc/sys/kernel/apparmor_restrict_unprivileged_userns ]; then
  PROFILE_TARGET="/etc/apparmor.d/$EXECUTABLE"
  install -m 0644 "$APP_DIR/resources/apparmor-profile" "$PROFILE_TARGET"
  # A chroot (image building) has no live kernel policy to replace; the file is loaded at boot.
  if ! { [ -x /usr/bin/ischroot ] && /usr/bin/ischroot; }; then
    if ! apparmor_parser --replace --write-cache --skip-read-cache "$PROFILE_TARGET"; then
      echo "Gugu: could not load the AppArmor profile $PROFILE_TARGET; Gugu would run without its process sandbox, so the installation stops here." >&2
      exit 1
    fi
  fi
fi
