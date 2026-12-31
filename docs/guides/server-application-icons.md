# Packaged application icons

A signed-in account can select a packaged icon by an opaque identifier.
The installation uses the default when signed out or when the identifier
is missing or absent from this build. The backend address has no bearing
on the selection. A user-editable picture cannot supply launcher artwork.
The application name, publisher, account directories, update feed and
signing identity stay the same.

## Build inputs

The repository ships an empty catalog. Use an isolated packaging checkout
and supply the same approved inputs before building the renderer, native
resources, or desktop bundle. Keep release-specific inputs out of the public
source tree. Everyone receiving the build can inspect all packaged icons.
Include only assets cleared for distribution.
Do not put credentials, tokens, or private URLs in this catalog.

For example, the file `apps/desktop/shared/application-icons.json` in the
packaging checkout could contain the following synthetic entries.

```json
{
  "icons": [{ "id": "north" }, { "id": "south" }]
}
```

Supply `assets/application-icons/north.png` and
`assets/application-icons/south.png` in the same checkout. Each input is
one opaque 1024 × 1024 PNG of at most 50 KiB (51,200 bytes). Keep important artwork
centered so the OS can apply its own mask. Use stable identifiers across
upgrades. Identifiers start with a lowercase ASCII letter and contain up to
32 lowercase letters and digits. The names `default`, `auto`, and Windows
device names are reserved. Identical artwork can share one identifier.
No server map, team names or other identifying fields belong in the catalog.

The normal desktop packaging hooks generate the platform images before
signing. Mobile builds use `pnpm cap:sync` for Android or
`pnpm cap:sync:ios` for iOS. Run the appropriate sync before opening a
native project after changing the catalog. Keep generated images out of Git.
When retiring an icon, remove its list entry and artwork together,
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
  A taskbar button keeps the icon its window first appeared with, so the
  client repaints the last choice before creating a window. Check a cold
  start as well as a switch while running.
- On macOS, try the Dock while running, then pin the app, quit and sign in
  again. The Dock extension reads the last applied identifier and uses
  artwork from the installed bundle. Finder keeps the signed app's original
  icon. Check the app and plug-in signatures after packaging. Adding the
  extension can trigger a system notice even for users of the default icon.
  Check the tile before the first launch and after the first quit on update.
- On Android, upgrade from a version with the original launcher activity,
  check that one launcher entry remains, and test app links, notifications,
  and launcher shortcuts. Repeat after dropping the currently selected icon.
  A new set of icon identifiers creates a new set of launcher aliases with
  one enabled default. The package replacement receiver restores the last
  applied identifier if still present. The default can appear briefly during
  this handoff. Check both retained and removed identifiers.
- On iPhone and iPad, check the system icon change prompt, relaunch on the
  same account, and switch back to the primary icon. OS support for changes
  and launcher refresh timing can vary.

Use two accounts on the same backend with different packaged identifiers.
Check switching in both directions, signing out, an unknown identifier,
a delayed reply from a previous account, a cold restart and an upgrade.

## Pinned distribution inputs

For an automated release, keep a separate versioned input directory with
`application-icons.json` and one `<id>.png` per entry at its top level.
Require the directory and catalog for every official build, even when shipping
only the stock icon. In that case use `{"icons":[]}` and freeze its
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
