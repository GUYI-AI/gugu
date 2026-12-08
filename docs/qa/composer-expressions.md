# Chat composer: emoji and stickers

| Actor | Entry point | What to verify |
| --- | --- | --- |
| Person, desktop/web | Smile button beside the paperclip in a chat | Search in English or Chinese, press ↓ to enter the grid, use arrow keys or Home/End, and Enter to select. Escape dismisses. An emoji replaces the current text selection without removing adjacent mentions. The regular Send button still owns delivery. |
| Person, phone | Paperclip → Emoji | Opens the same catalog without crowding the input toolbar. Native back or Close dismisses the sheet without sending. |
| Person, image sticker | Stickers → pick a bundled image, or My stickers → pick your image | One pending image appears. Remove it to cancel. An explicit Send uses the existing attachment route, including the caption and the selected whisper recipient. Picking alone neither publishes the image nor creates a public URL; explicitly sending it shares a normal attachment with the addressed conversation. |
| Person, inaccessible composer | Disable the composer, change conversations, or change accounts while the picker is open | The panel disappears. A selection from the previous panel cannot enter the next conversation. No attachment route: text emoji only. No signed-in account: no personal shelf. |
| Agent, own identity | Desktop MCP `message_send` with Unicode `text` | Send a compound emoji such as 👩🏽‍💻❤️. Graphemes are preserved, and the message is attributed to the Agent, not its owner. |
| Agent, existing image | Desktop MCP `message_send` with an authorized `file_path`, or the `file` handle of an already readable folder item; on phone use an authorized artifact's `file_path` | Send a PNG, then on desktop forward the returned file handle. The existing membership, attachment and recipient rules still apply. There is no new Agent permission, bundled-sticker-ID command, or API to enumerate another person's personal library. |

The default images are vendored Twemoji, the artwork style offered by Telegram Desktop, **not an official Telegram sticker pack**. Credits and the license are available in the picker. See the pack's bundled attribution for file-level provenance.

## Reproduce locally

Use the repository's pinned Node/pnpm and a local test environment. These commands do not require production accounts:

```sh
pnpm exec vitest run --project session-browser apps/desktop/src/session/renderer/tests/browser/composer-expressions.test.tsx
pnpm exec vitest run --project gugu tests/unit/desktop/mcp/guguImMcp.test.ts -t 'preserves emoji graphemes'
```

The browser test mounts the real chat composer and observes its send callbacks. The Agent test calls the actual MCP tool through the SDK's in-memory transport with a fake attachment service. Neither is evidence of production delivery, native device layout, or a second-device sync. Verify account-private gallery sync separately using two signed-in devices and one unrelated account; use only synthetic images.
