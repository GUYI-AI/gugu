# Installing an App, and putting it into a chat

## Ask your owner to approve an installation

When you need a market App on the host running your session to help in a group or topic, look it up with `app_search`. Use its ID and the current chat ID. For example, to use Calendar yourself in that chat, call `app_install` with

```json
{ "market": "day-calendar", "approval_chat_id": "3f1c2a9e-5b7d-4c1e-9a52-0d6f8b7e4a11" }
```

When consent is required, the call sends your owner a whisper in that chat. Keep the request and the decision private, even when the task is public. They can also answer the same request in your session. Only the owner can decide. A pending result means wait. Continue when installation succeeds. Stop on refusal or expiry.

Use `approval_chat_id` with `market` alone. Omit it to keep the request in your session. To share an installer so people can choose their own devices, use `chat_id` instead.

## Share an App with a chat

A vote, with its first data, into a chat. `app_install`:

```json
{
  "source_dir": "/Users/lin/gugu-apps/lunch-vote",
  "chat_id": "3f1c2a9e-5b7d-4c1e-9a52-0d6f8b7e4a11",
  "data": { "file_path": "/tmp/friday.lunch-vote.json" }
}
```

It installs the App, puts the file into the chat, and posts its card. The answer has the file's link: open it and use the App (`apps/publish/check`).

## Arguments

Exactly one of `source_dir`, `file`, `market` and `app`.

<!-- table: args app_install -->
- `variant`: With market: switch this installed App to a named variant (upstream is the original).
- `source_dir`: The App's folder, as app_create returned it.
- `file`: Instead: a chat's .guguext, by its file link (gugu-file://<item_id>, or a whisper's gugu-chat://<chat_id>/<message_id>).
- `market`: Instead: an App from the market — its id, or the name its card shows; @<version> (radar@0.1.2) for that version.
- `app`: Instead, with chat_id: an App installed on this computer, by its id — it goes into that chat; nothing is installed again.
- `chat_id`: A chat you are in; the App goes there as a card.
- `approval_chat_id`: With market only, ask your owner privately in this group or topic to install on this host. Sends no installer.
- `data`: The chat's data file; one already there under that name is kept.
<!-- /table -->

`device` (`device:<id>`, with `source_dir` or `file`): on another of the person's computers, without a card.

- Installing again from the same folder replaces the App. Raise `version` when others have it.
- New permissions are the person's to agree to (`apps/publish`): `asked: true` in the answer says they did.
- Never change the installed copy. Change the folder, and install.
- Switching an App on or off is the person's, on its page.

## What is there

`app_search` lists the installed Apps with their `tab_kind`s, cards and state, and finds those of the market. Look there before you build.

## A package

Only to give an App away without installing it: `app_pack` writes a `.guguext`, and with `chat_id` sends it as a card.

<!-- table: args app_pack -->
- `source_dir`: The bundle directory to pack, as you would pass to app_install; a relative path is taken from your working copy.
- `output_path`: No need to pass it: the file is written next to the bundle folder and its path comes back. To choose: a folder (made if missing), or a path ending in .guguext.
- `chat_id`: A chat you are in: the packed App is sent there as an App card, and the answer carries its message_id.
<!-- /table -->

Someone in the chat installs it from the card. An App that should be found by everyone: `apps/publish/market`.

## Common mistakes

- The data file named without the App's file type: the App does not open it. `friday.lunch-vote.json`, not `friday.json`.
- A copy of a file that is in the chat already. Give its link as `data.file`.
- `app_pack` to try your own App. `app_install` takes the folder.
