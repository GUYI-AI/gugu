# Personal sticker gallery: release and acceptance

The “My stickers” tab is private to the signed-in account; it is not a team pack. The gallery is cloud-backed. Install the **companion identity migration** before releasing this client. An unavailable RPC is a visible sync error, never an empty personal gallery or a successful local-only import.

## Boundaries

- The picker accepts PNG, JPEG, WebP and GIF up to 4 MiB, 4,194,304 pixels and 4,096 px per side. It normalizes a still image (first frame) and thumbnail on device before saving; originals and EXIF do not enter the gallery.
- Saves use only the signed-in identity RPC. The backend owns the 24-item quota and both image-size caps (256 KiB / 12 KiB). The list reads thumbnails only. Open the tab again to fetch another device’s changes. A bounded in-memory thumbnail cache is cleared on account switches; there is no offline mutation queue.
- Importing does **not** send a chat message. Selecting a sticker stages an ordinary image attachment in the current draft. Sending and visibility follow that conversation’s existing authorizations. Removing a gallery item does not delete attachments that were already sent.
- Default pack assets do not count against the gallery limit. An agent does not get access to the owner's private gallery or a new file permission merely by joining a group.

## Local or isolated staging acceptance (never use production)

1. With the companion migration installed, sign into two client profiles with account A. On A1, import a distinctive PNG. Verify it appears without sending a message. Reopen the personal tab on A2; verify its thumbnail appears, stage the image, and send to an authorized test chat. Verify image rendering at the recipient, not just an optimistic local bubble.
2. Switch A2 to account B or sign out while the picker is open. A's thumbnails must not survive the account transition. Listing, reading and deleting the same seeded UUID with B's test session must not reveal or delete A’s row. An anonymous caller has no RPC access.
3. Remove the sticker on A1 (Manage → select → Remove). On A2 as A again, reopen: no gallery item. The previously sent chat attachment still follows the chat's ordinary retention policy.
4. Compete for the final slot from two signed-in clients. The server must accept no more than 24 total, report the full condition, and leave independent accounts unaffected. Disconnect and reopen: a sync error and retry are visible; no successful import is claimed.

In-repo tests cover the image converter, account-bound client and real browser picker with a replaced RPC transport. Backend SQL tests and an authenticated multi-device staging pass are separate evidence.
