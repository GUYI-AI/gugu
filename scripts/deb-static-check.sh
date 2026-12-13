#!/bin/bash
# @@@q1229-deb-check - what a built Gugu deb must be before anyone installs it (electron-builder.cjs @@@q1229-deb):
# a root-owned, non-writable tree at /opt/<package> that every user can run, no SUID helper, a desktop entry that
# starts the binary without --no-sandbox, the one-path AppArmor profile, deb as package-type (apt updates it, the
# in-app updater stays off), and the APT source kept as a conffile.
# Usage: bash scripts/deb-static-check.sh <path-to-deb>
set -euo pipefail
DEB="${1:?用法: deb-static-check.sh <path-to-deb>}"
fail() { echo "::error::$DEB: $*" >&2; exit 1; }

PKG=$(dpkg-deb -f "$DEB" Package)
case "$PKG" in gugu|gugu-beta) ;; *) fail "unexpected package name '$PKG'" ;; esac
MAINTAINER=$(dpkg-deb -f "$DEB" Maintainer)
case "$MAINTAINER" in *@invalid*|'') fail "placeholder Maintainer '$MAINTAINER'" ;; esac
[ "$(dpkg-deb -f "$DEB" Homepage)" = https://gugu.nextmind.space ] || fail "Homepage is '$(dpkg-deb -f "$DEB" Homepage)'"
[ -n "$(dpkg-deb -f "$DEB" Description | head -1 | tr -d ' ')" ] || fail "empty Description"
[ "$(dpkg-deb -f "$DEB" Section)" = net ] || fail "Section is '$(dpkg-deb -f "$DEB" Section)'"
APP="./opt/$PKG"
LISTING=$(dpkg-deb -c "$DEB")

# Paths: ASCII only, and only where the package is meant to write.
LC_ALL=C grep -q -P '[^\x00-\x7F]' <<<"$LISTING" && fail "non-ASCII path in the package"
awk '{print $6}' <<<"$LISTING" | grep -v -E "^(\./|\./opt/|$APP/.*|\./usr/|\./usr/share/|\./usr/share/(applications|icons|doc|keyrings)/.*|\./etc/|\./etc/apt/|\./etc/apt/sources\.list\.d/|\./etc/apt/sources\.list\.d/$PKG\.sources)$" \
  && fail "files outside the expected locations (listed above)"
# Modes: every directory 755, nothing group/world-writable, no setuid/setgid anywhere (chrome-sandbox included).
awk '$1 ~ /^d/ && $1 != "drwxr-xr-x" {print}' <<<"$LISTING" | grep . && fail "directories above are not 755"
awk '$1 ~ /^-/ && (substr($1,6,1) == "w" || substr($1,9,1) == "w") {print}' <<<"$LISTING" | grep . && fail "group/world-writable files above"
awk '$1 ~ /[sS]/ {print}' <<<"$LISTING" | grep . && fail "setuid/setgid files above"
awk '$2 != "0/0" {print}' <<<"$LISTING" | grep . && fail "files above are not owned by root"

WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
dpkg-deb -R "$DEB" "$WORK"

DESKTOP="$WORK/usr/share/applications/$PKG.desktop"
[ -f "$DESKTOP" ] || fail "no $PKG.desktop"
grep -qx "Exec=/opt/$PKG/$PKG %U" "$DESKTOP" || fail "desktop Exec is '$(grep '^Exec=' "$DESKTOP")', expected /opt/$PKG/$PKG %U"

PROFILE="$WORK/opt/$PKG/resources/apparmor-profile"
[ -f "$PROFILE" ] || fail "no AppArmor profile in resources/"
grep -qx "profile $PKG /opt/$PKG/$PKG flags=(unconfined) {" "$PROFILE" || fail "profile does not attach to exactly /opt/$PKG/$PKG"
[ "$(grep -cvE '^\s*$' "$PROFILE")" = 5 ] && grep -qx '  userns,' "$PROFILE" || fail "profile grants more than userns"

[ "$(cat "$WORK/opt/$PKG/resources/package-type")" = deb ] || fail "resources/package-type is not deb"
grep -qx "/etc/apt/sources.list.d/$PKG.sources" "$WORK/DEBIAN/conffiles" || fail "APT source is not a conffile"
[ -s "$WORK/usr/share/keyrings/$PKG-archive-keyring.gpg" ] || fail "no archive keyring"
grep -q '4755' "$WORK/DEBIAN/postinst" && fail "postinst still makes chrome-sandbox SUID"
grep -q 'Skipping the installation of the AppArmor profile' "$WORK/DEBIAN/postinst" && fail "postinst is electron-builder's template"

echo "deb-static-check: $DEB ($PKG $(dpkg-deb -f "$DEB" Version)) ok"
