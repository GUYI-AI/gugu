# Image previews in Gugu Server

Gugu Server uses sharp 0.35.5 (Apache-2.0) to load the libvips 8.18.7 shared
library. Gugu redistributes the upstream prebuilt library without modification.
The library and its use are covered by the GNU Lesser General Public License
version 3 or later. The [LGPLv3](LGPL-3.0.txt) incorporates the [GPLv3](GPL-3.0.txt).
Both texts are included here. The platform package's README lists the licenses
of the individual components. Its `versions.json` records the versions shipped.

## Source downloads

The following links provide the source archives for the LGPL components of
the prebuilt library. The build recipes below include upstream patches, build
options, and the remaining dependencies.

| Component | Source |
| --- | --- |
| libvips | [8.18.7](https://github.com/libvips/libvips/releases/download/v8.18.7/vips-8.18.7.tar.xz) |
| FriBidi | [1.0.17](https://github.com/fribidi/fribidi/releases/download/v1.0.17/fribidi-1.0.17.tar.xz) |
| GLib | [2.90.0](https://download.gnome.org/sources/glib/2.90/glib-2.90.0.tar.xz) |
| libexif | [0.6.26](https://github.com/libexif/libexif/releases/download/v0.6.26/libexif-0.6.26.tar.xz) |
| libheif | [1.23.5](https://github.com/strukturag/libheif/releases/download/v1.23.5/libheif-1.23.5.tar.gz) |
| librsvg | [2.63.2](https://download.gnome.org/sources/librsvg/2.63/librsvg-2.63.2.tar.xz) |
| Pango | [1.58.2](https://download.gnome.org/sources/pango/1.58/pango-1.58.2.tar.xz) |
| proxy-libintl | [0.5](https://github.com/frida/proxy-libintl/archive/0.5.tar.gz) |

## Building and replacing the shared library

Download the [sharp source](https://github.com/lovell/sharp/archive/51a990faa26ade5586a4934ac9673c98d8893326.tar.gz)
and the [sharp-libvips build scripts](https://github.com/lovell/sharp-libvips/archive/ebb95f8add54eee8bed840e3fb587e4cbec857d7.tar.gz).
Extract the latter archive and consult `versions.properties` and `build.sh`.

- Linux and macOS use `build/posix.sh`. Run `./build.sh` with the target
  `linux-x64`, `linux-arm64v8`, `darwin-x64` or `darwin-arm64v8`.
- Windows x64 uses the web build from [build-win64-mxe 8.18.7](https://github.com/libvips/build-win64-mxe/archive/refs/tags/v8.18.7.tar.gz).
  Its README and build directory describe the dependency sources and patches.
  See `build/win.sh` in sharp-libvips for the packaging steps.

You may replace the library with an interface-compatible modified version and
reverse engineer the combined work to debug those modifications. With the server
stopped, replace the shared libraries in the matching directory under the
installation root and keep their filenames.

- Linux and macOS use `app/node_modules/@img/sharp-libvips-<platform>-<arch>/lib/`.
- Windows x64 uses `app/node_modules/@img/sharp-win32-x64/lib/`.
