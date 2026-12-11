# Permissions: what to ask for, and when the person is asked

Your App has only what its manifest asks for and the person agreed to. Read this before you write `permissions`: ask for what the App uses now, nothing for later.

Giving an App to others:

<!-- table: pages publish -->
- `apps/publish/check`: Checking your App: look at it, and use it
- `apps/publish/fork`: Changing an App someone else wrote: a fork
- `apps/publish/market`: Putting an App on the market
- `apps/publish/share`: Installing an App, and putting it into a chat
<!-- /table -->

## Example

A board that tells a card's owner, and looks up papers. In `manifest.json`:

```json
{ "permissions": { "capabilities": ["chat:read", "chat:relay"], "network": ["export.arxiv.org", "*.semanticscholar.org"] } }
```

```js
const answer = await fetch('https://export.arxiv.org/api/query?search_query=all:graphs') // a host you named: fetch works
```

## In manifest.json

<!-- table: manifest permissions capabilities network -->
- `capabilities`: The words below.
- `network`: Up to 16 bare hostnames, a leading `*.` allowed: https and wss there, nothing else.
<!-- /table -->

`bindings`: `apps/agents/binding`. `credentials`: `apps/data/credentials`.

Your own bundle and any host you did not name are told apart by the sandbox: localhost, `*.local` and bare IP addresses are always refused.

## The words

<!-- table: capabilities -->
- `files:read`: the files of any chat the person is in, and of this computer's sessions
- `files:read:all-machines`: sessions on their other computers too
- `files:write`: making and changing those files. It does not give reading
- `chat:relay`: `dispatch` to a member of a chat, as the person
- `chat:read`: which chats the person is in, who is in them, and what was said there
- `chat:unread`: the unread mark of the one conversation the person chose for you
- `chat:files`: that conversation's files, only read
- `chat:draft`: a draft into that conversation's composer
- `chat:surface`: your page drawn beside that conversation
- `chat:schedules`: the schedules of the agent that conversation is with
- `chat:schedules:control`: changing them; with `chat:schedules`
- `agents:read`: the agents you started, and how they are doing
- `agents:read:all`: every agent on this computer
- `agents:read:all-machines`: on all their computers
- `agents:history`: what the agents you started said
- `agents:history:all`: what every agent on this computer said, and recorded command-line sessions
- `agents:control`: starting agents, telling and stopping the ones you started
- `agents:control:all`: any agent on this computer
- `agents:control:all-machines`: on all their computers
- `agents:tools`: your programs and skills, given to the agents on this computer. Declared exactly when you contribute either
- `scripts:run:all-machines`: running scripts the person approved, on this computer and machines they reach over SSH
- `prompts`: the person's own prompts, read and changed
- `notifications`: banners
<!-- /table -->

Of words that widen one another (`agents:read`, `agents:read:all`), declare one: the widest has the others. `files:write` does not read: ask for both when you do both.

## What needs none

The file the person opened with you (`getContext().file`), and what an agent hands your tool. `gugu.dispatch` without `to`, or with `draft`: the person's own press agrees. Your own folder (`apps/data/own`), the look, menus, dialogs, links.

## When the person is asked

An App that asks for nothing new installs at once, and so does installing it again with the same words. Otherwise gugu asks the person, and only they can agree: tell them first what it asks for and why.
They can take any word back later. The call then fails with `denied`, `getContext().capabilities` no longer has it, and the page loads again.

## Common mistakes

- `files:read` for the file the page was opened on.
- "Please grant everything" on an empty page. Say which thing does not work, and go on with the rest.
