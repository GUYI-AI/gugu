# Server-specific application icons

One release can include multiple application icons. A server change already
relaunches the desktop or reloads the native phone page. On that boundary
the client reads its saved server, selects an icon by exact HTTPS origin,
and applies it through the OS. A restart or an application update resolves
the same mapping again. Returning to the built-in service, connecting to an
unlisted origin, or removing a mapping restores the installation default.

This is an installation-wide preference derived from the current backend.
It has no picker. Signing out, switching teams on that server, or editing
a team logo does not select a different launcher icon. The application name,
publisher, account directories, update feed, and signing identity stay the same.

## Build inputs

The repository ships an empty catalog. Use an isolated packaging checkout
and supply the same approved inputs before building the renderer, native
resources, or desktop bundle. Keep release-specific inputs out of the public
source tree. Everyone receiving the build can inspect all packaged icons
and mapped origins. Include only assets and addresses cleared for distribution.
Do not put credentials, tokens, or private URLs in this catalog.

For example, the file `apps/desktop/shared/application-icons.json` in the
packaging checkout could contain the following synthetic entries.

```json
{
  "icons": [{ "id": "north" }, { "id": "south" }],
  "servers": {
    "https://north.example.invalid": "north",
    "https://south.example.invalid:8443": "south"
  }
}
```

Supply `assets/application-icons/north.png` and
`assets/application-icons/south.png` in the same checkout. Each input is
one opaque 1024 × 1024 PNG without an alpha channel. Keep important artwork
centered so the OS can apply its own mask. Use stable identifiers across
upgrades. Identifiers start with a lowercase ASCII letter and contain up to
32 lowercase letters and digits. The names `default`, `auto`, and Windows
device names are reserved. Multiple origins can share one identifier.
Use canonical origins, including non-default ports and excluding paths,
credentials, trailing slashes, and wildcard hostnames.

The normal desktop packaging hooks generate the platform images before
signing. Mobile builds use `pnpm cap:sync` for Android or
`pnpm cap:sync:ios` for iOS. Run the appropriate sync before opening a
native project after changing the catalog. Keep generated images out of Git.
When retiring an icon, remove its mapping and its list entry together,
including on all release branches. Keep the next release on the same
application identity and upgrade channel.

## What to verify

- On Windows, check the running window and tray, installed shortcuts and
  copies that were pinned before the upgrade. Only links matching the
  installation are eligible. Check the visible taskbar tile after quitting
  and reopening. Windows can still show a cached pinned image even when the
  shortcut points to the new icon. After each icon change, users may need
  to unpin the old taskbar item and pin the running app again, or pin the
  updated desktop shortcut. The application never changes the pin state.
- On macOS, try the Dock while running, then pin the app, quit and sign in
  again. The Dock extension reads the last applied identifier and uses
  artwork from the installed bundle. Finder keeps the signed app's original
  icon. Check the app and plug-in signatures after packaging. Adding the
  extension can trigger a system notice even for users of unlisted servers.
  Check the tile before the first launch and after the first quit on update.
- On Android, upgrade from a version with the original launcher activity,
  check that one launcher entry remains, and test app links, notifications,
  and launcher shortcuts. Repeat after dropping the currently selected icon.
  A new set of icon identifiers creates a new set of launcher aliases with
  one enabled default. The package replacement receiver restores the last
  applied identifier if still present. The default can appear briefly during
  this handoff. Check both retained and removed identifiers.
- On iPhone and iPad, check the system icon change prompt, relaunch on the
  same server, and switch back to the primary icon. OS support for changes
  and launcher refresh timing can vary.

For each platform use two mapped origins, an unmapped origin, a failed
connection, a cold restart and an in-place update. Check both existing and
fresh installations. An unchanged server should keep its icon without
requesting the same change twice.

## Pinned distribution inputs

For an automated release, keep a separate versioned input directory with
`application-icons.json` and one `<id>.png` per entry at its top level.
Require the directory and catalog for every official build, even when shipping
only the stock icon. In that case use `{"icons":[],"servers":{}}` and freeze its
digest like any other input. Missing files, an empty file or missing fields
are errors. The target client revision must support staging this form before
enabling the release workflow. Use non-interlaced, 8-bit RGB images. Stage it in each isolated checkout,
before dependency installation, build cache lookup and bundling. Node 24
is sufficient to stage these files. The tool emits only the digest on success.

```sh
digest=$(node scripts/build/stage-application-icons.mts "$ICON_SOURCE_DIR") || exit 1
export GUGU_APPLICATION_ICONS_SHA256="$digest"
```

Compute the expected digest once from the pinned input. Pass it to every
platform and architecture, including container builds. On those workers set
the variable **before** running the same staging command so a different catalog
or image fails the job. Include the digest in artifact cache keys and verify
the recorded source identity before reusing an artifact.

The staging directory is `.local/application-icon-input/<digest>/`. The source
checkout stays clean. For local builds without distribution inputs, skip staging and
leave the variable unset. The client then uses the checkout's catalog and
ignores previous staging directories. Setting the variable to an empty string
is an error. Do not ship one platform from an earlier set of images.
