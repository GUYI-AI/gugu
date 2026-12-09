# Sticker paste and agent tools

Base: `8bf74438ac051ee2dfb84178f691deaa53ccd732`; branch `feat/sticker-paste-and-agent-tools`.
Backend contract: `gugu-supabase/docs/contracts/sticker-library-metadata.md` at `67e2a0261e1723f835f874216ddac7978fa9d8b8`, with the revised SHA-only and `p_view: deleted` contract. No deployment or migration is performed by this client change.

## Uniformity

- Heart-panel paste and multi-file picker use one `savePickedStickers` pipeline and the existing 60-file bound, normalization, owner generation and import-receipt reconciliation. Text/search paste and composer paste are left alone. One batch notice counts imported, duplicate and failed; undo only names the acknowledged new IDs and revision 1.
- Delete uses the existing `remove_my_sticker`; the 8-second notice calls `restore_my_sticker` for the same ID and its deletion revision. The old in-memory pixel copy and re-upload/new-ID undo is removed. No recently-deleted UI is added; its placement is deferred to design.
- The organizer reads recoverable items through the existing paginated `list_my_sticker_page` with `p_view: deleted`. Only id/name/revision/deletion/expiry are returned to the agent, never thumbnails. The retention budget may evict older tombstones before seven days, so restore can legitimately return missing.
- Desktop and Android register the same `sticker_save`, `sticker_catalog`, `sticker_manage` semantics. Shared core owns explicit-owner request checks, source checks, bounded metadata, semantic candidate projection and max-20 revisioned writes. The host adapter only supplies its established actor/message/file reader/scaler.
- `message_send` accepts a personal sticker ID, reuses the existing attachment publication flow, and sets the backend-supported `is_sticker` marker (`attachments-core.ts` share contract). Legacy exact-name selection remains compatible; built-in IDs, arbitrary URLs and foreign-owner selectors are not admitted.
- Deduplication is SHA-only, per the latest decision. No perceptual field, hash, threshold or near-image claim is shipped.

## Permission and provenance

`owner_request_message_id` is a source message to read, not an outgoing message ID chosen by the agent. Desktop `messagesAs` and Android `createPhoneChatAccess().message` read `chat.messages_by_id_as` as the agent. Sender must be the bound owner and the request explicit. Saving requires the request to reply to the source (or to be that source). Image text, jokes, another author, whispers, retractions and unreadable sources do not authorize a write.

The source image is read through the existing file capability; its message pointer and SHA are checked again after decoding. `checkStickerActor` runs before every write. Android rejects archived/forked local actors in addition to its current owner/device checks; desktop retains its existing fork/live-owner gate.

A direct session-local human turn without a chat message ID has no trusted per-turn owner-request record in the current sticker MCP context. Tool arguments are not proof. Such writes explicitly fail closed and ask for a readable owner chat request. No fabricated IDs or owner impersonation.

## Description and animation boundaries

Human-pasted pictures have no generated description. Existing macOS OCR remains **name-only**. Agents may supply optional bounded description/other metadata themselves, without another model call. A later `image_description` ticket integration must be separate, one ticket per human batch and always revoked; no unconfirmed service or private credential is used here.

The existing renderer paste path preserves supported animation. The current main-process/Android scaling seam does not preserve all frames, so agent save explicitly refuses animations rather than silently saving frame 1. The shared bounded animation-container parser is reused to enforce that refusal.

## Verification

Relevant mock tests and Chromium component tests run only in a dedicated `dot-sticker-client` box on the approved Linux host, with one shared heavy lock. No Gugu build, running client, full suite, real attachment submission, production data, private image or model request is used.

Final isolated run: 6 Vitest unit files **348/348**, the sticker-library Chromium component file **12/12**, and the Android phone-agent-files fixture file **13/13**. Total: **373 passed across 8 related files**. Evidence was copied back to the dedicated Mac QA directory before server cleanup. The Android raw-source test uses the same single Pi EXIF module alias as the existing phone bundler; no app build is performed. Native Finder/Explorer clipboard formats, a running Electron/Android client, iOS behavior, real deployed API compatibility and the 20-image real-model evaluation have not been verified. The model evaluation is deferred by the updated task. iOS runtime support is unchanged.
