# Checking your App: look at it, and use it

`app_check` opens an installed App as a hidden page, where it really opens, and answers what went wrong and how it looks. Run it after every install. "Installed" is not "works".

## Example

On its data file, as a person would use it, `app_check`:

```json
{
  "tab_kind": "lunch-vote.main",
  "file": "gugu-file://3f1c2a9e-5b7d-4c1e-9a52-0d6f8b7e4a11",
  "steps": [
    { "click": { "role": "button", "name": "Noodles" } },
    { "waitFor": { "text": "1 vote" }, "look": true }
  ]
}
```

## What comes back

- `loaded`, `errors` with their source and line (those of earlier real pages are marked), and the console. A `hint` is advice.
- `snapshot`: the page as its accessibility tree, a line for each control: `- button "Noodles"`.
- Pictures, light and dark: as wide as where it opens, and 412 wide when it goes on phones.
- `page`: the page stays as you left it. Give it back with `tab_kind` and `steps` to go on there.

Read the errors, then look at the pictures. Fix, install, check again, until it is `ok` and looks right.

## Arguments

<!-- table: args app_check -->
- `tab_kind`: "<id>.<tab>" from app_install/app_search; inferred for a widget message, otherwise required.
- `message_id`: A widget message (msg:…) you can read; checks that card with its original data. Instead of file/chat_id/file_path.
- `widget_id`: Instead of message_id: the registered widget identity.
- `file`: A chat's file the tab opens, its gugu-file:// link (workspace__list): it runs opened on that file, in that file's chat. An App of chat files wants it.
- `chat_id`: Only without file: a chat you are in, and the tab runs as it does in that chat's side panel. With file it must be that file's chat.
- `file_path`: Instead, in a session: a file of your working copy the tab opens, as opening it there would.
- `steps`: Once it settled, in order, as a person would: {"click":{role,name}}, {"fill":{role,name},"text"}, {"press":"Enter"} (or Escape, Tab, Backspace, an arrow: on what has the focus), {"waitFor":{role,name} or {text}} (up to 5 s); "look": true adds a picture after that step. Name a control by its role and name as the snapshot says them; several alike: add "within": {role,name} or {role,text}. One match or the step fails, listing candidates; the first failure stops the rest. Up to 15 s in all.
- `phone`: With steps: run them at a phone's width, tapping instead of clicking.
- `look`: Include pictures (default true).
- `page`: The page an earlier app_check of yours answered with: the steps go on there, where it was left (its selection, scroll, open dialog). Alone with tab_kind and steps.
<!-- /table -->

What the steps do is real: files change and messages go out, in your name (`getContext().operator`). What would change the person's screen or composer is answered as `shown` instead.

A step finds a control by role and name, so:

- an icon alone has an `aria-label`;
- a button on every card: name the card, `<article aria-labelledby="t3"><h3 id="t3">…`, and add `"within": { "role": "article", "name": "…" }`;
- a control you draw has `role="button"`, an `aria-label` and `tabindex="0"`.

## A card in a message

`message_id` or `widget_id` opens that card with its data and sender, 420 px wide, or in a phone's bubble with `phone: true`. A card that cannot be shown answers `rendered: false` and why. Votes you cast are an agent's: show them as one.

## gugu's own settings page

`app_check` drives pages of yours. An App that has only settings (`apps/ui/settings`): open it with its `tab_kind`, and look at its settings and whether its program runs.

## Common mistakes

- Only the pictures looked at: an empty list looks fine. Do what the App is for.
- A person told it is done after `app_install`.
