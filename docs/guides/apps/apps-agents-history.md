# Reading what an agent and its person said

One agent you see in listAgents (`apps-agents`), on this computer.

Needs `agents:history` (or `agents:history:all`):

- `readAgentHistory(agentId, before?)` →
  `{ messages: [{ messageId, sender, text, turnId, seq, startedAt }], nextCursor }`,
  oldest turn first (newest last), capped per call. `nextCursor` is `null` once you reach the beginning;
  otherwise pass it back as `before` for the previous page.
- **Read from the record the agent's engine keeps** (claude, codex, opencode), as the session page shows it: terminal
  and closed agents too; other engines' agents only while open. Reading never opens an agent.
- `error.code`: `not-found` (not visible; worded as no such agent), `unavailable` (there, not readable now),
  `invalid` (a `before` that is no page's `nextCursor`).
- **`nextCursor` is the only end-of-conversation judge, not `messages.length`.** Paging is
  by turn, filtering is by message, so a page can come back empty while `nextCursor` is
  still set — those turns were all thinking and tool calls, nobody spoke. Keep paging until
  `nextCursor` is `null`.
- `text` is what was said; thinking and tool calls are deliberately left out (their shape changes for reasons
  that are not your tab's).
- Scope is its own: this capability does NOT ride on `agents:read`. An agent outside your
  scope is refused with the same sentence as one that does not exist, because whether it
  exists is itself something you were not granted.
- This is the person's conversation, including whatever they pasted into it. Read it because
  your tab needs it, not because you can.
