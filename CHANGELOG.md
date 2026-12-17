# Gugu for macOS — changelog

These entries summarize published **macOS client** builds. Each heading links to the dated release notes. For a source checkout, identify the branch and commit alongside the [package manifest](package.json).

## [0.3.26](https://gugu.nextmind.space/help/en/release-notes/macos/#v0.3.26) — 2026-12-17

### Added

- Play audio in a file preview. In a PDF or HTML preview, select a passage to copy, cite or comment on it.
- Find group invitations and friend requests under the notification bell.

### Improved

- The window stays responsive during long streaming replies.
- The updater checks that a release is still published before restarting.

### Fixed

- Opening a long session with many images could exhaust memory and crash the client.
- Switching models could carry over the previous model’s reasoning effort.

**Upgrade guidance.** Use Gugu 0.3.11 or later on the other computers and phones you use with this version.

## [0.3.25](https://gugu.nextmind.space/help/en/release-notes/macos/#v0.3.25) — 2026-12-15

### Fixed

- A long session containing a rewind could trigger repeated processing and fill the disk.
- Large reviews now arrive as consecutive messages with continuous comment numbers.
- A video stored on a device can play again after its first viewing.
- A detached Markdown window now shows the correct collaborator’s cursor.

## [0.3.24](https://gugu.nextmind.space/help/en/release-notes/macos/#v0.3.24) — 2026-12-14

### Added

- Use a single picker to choose emoji and stickers.
- Check live MCP connection status in a Codex conversation.

### Improved

- File previews, photos and videos recover when the network connection returns.
- The main window remembers its size and position between launches.

### Fixed

- Messages sent to a busy or newly created terminal agent could arrive late, merge with another message or disappear.

[Browse the full macOS history](https://gugu.nextmind.space/help/en/release-notes/macos/) / [Choose a download for your device](https://gugu.nextmind.space/en/#downloads)
