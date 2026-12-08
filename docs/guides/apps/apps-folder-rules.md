# A chat folder's rules

A chat can restrict what is done in its folder: rules deny create, rename, move or delete by path, with conditions.
The backend checks them on every write of the folder, whoever writes (a person, an agent, an App). API 74.

- `gugu.files.rules({ chat })` (`files:read`) → `{ chat, rules, revision, updatedAt, canEdit }`: the rules as their text
  (`''`: none), and whether whoever reads may change them. Every member reads; `chat` is the chat whose folder it is
  (a topic's source chat).
- `gugu.files.setRules({ chat }, text, { revision })` (`files:write`) replaces the whole text; `''` ends the rules.
  `revision` is the one `rules` answered: rules someone else changed since are `content-changed`, nothing saved.
  Text that does not parse is `invalid` with `detail: { reason: 'rules-syntax', line, column, message }`. A group's owner
  and admins change its rules, either side of a private chat changes that chat's; anyone else is `denied`.
- A write a rule refuses (`create`, `upload`, `rename`, `move`, `remove`, `copy`, `replace`) throws `denied` with
  `detail: { reason: 'folder-rule', op, path, match, line, rule, message? }`: the statement that refused, and what its
  author wrote for people. Show `detail.message ?? detail.rule`.

```
match "/contracts/**" {
  deny create, rename if kind != "folder" && !name.matches(r"^[0-9]{8}-.+\.pdf$") : "Name contracts 20261204-title.pdf"
  deny delete unless actor.role in ["owner", "admin"]
}
```

The language (paths, operations, conditions, limits) is the backend's: gugu-supabase `docs/folder-rules.md`. Agents read
and replace a chat's rules with the Files App's `workspace__rules` tool, whose description teaches it.
