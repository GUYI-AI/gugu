# Cards in messages

Use a card for one small thing people answer where it is said: a vote, an approval, a score. The card is a tab of your App drawn in a chat
message. Anything larger is a page (`apps/ui/tab`).

## Example

A vote in a message. In `manifest.json`:

```json
{
  "permissions": { "capabilities": ["files:read", "files:write"] },
  "contributes": { "tabs": [{ "name": "vote", "title": "Vote", "entry": "main.html", "widget": { "height": 160 } }] }
}
```

`main.html`:

```html
<!doctype html>
<meta charset="utf-8">
<h3 id="question"></h3>
<div class="row" id="options"></div>
<script type="module" src="app.js"></script>
```

`app.js`:

```js
const { widget, chat } = await gugu.getContext()
if (!widget) document.querySelector('#question').textContent = 'Votes sent to a chat open here.'
else {
  // What was sent never changes; the votes are a file of the chat, one for each card, made once however many open it.
  const entry = await gugu.files.create(
    { chat: chat.id, folder: 'apps/lunch-vote/widgets', name: `${widget.id}.json` }, { votes: {} }, { ifExists: 'use' })
  const f = await gugu.files.open(entry)
  const me = f.presence.self.userId
  document.querySelector('#question').textContent = widget.data.question
  const buttons = widget.data.options.map((option) => {
    const button = document.createElement('button')
    button.addEventListener('click', () => { f.data.votes[me] = option })
    return Object.assign(button, { value: option })
  })
  document.querySelector('#options').replaceChildren(...buttons)
  const draw = () => {
    const votes = Object.values(f.data.votes)
    for (const button of buttons) button.textContent = `${button.value} ${votes.filter((vote) => vote === button.value).length}`
  }
  f.onChange(draw)
  draw()
  await gugu.ready()
}
```

An agent sends it with `widget_send`:

```json
{ "chat_id": "chat:…", "app": "lunch-vote", "view": "vote", "text": "Vote: lunch on Friday", "data": { "question": "Lunch?", "options": ["Noodles", "Dumplings"] } }
```

## Declaring and drawing

<!-- table: manifest contributes.tabs widget -->
- `widget`: `{ "height": 64–520 }`: this tab can be sent as a message card.
<!-- /table -->
<!-- table: calls ready -->
- `gugu.ready()` (a page only; API 64): Your message card has drawn its content.
<!-- /table -->

Not with `hostPage`, `perSession`, `opensFiles` or `chatFile`. The tab is also one of the App's pages, with no `widget` in its context.
The desktop shows the card's last picture until `gugu.ready()`.

`getContext().widget`: `id`, the card, the same wherever it is shown; `messageId`, the message showing it (the original, or one that cites it);
`originMessageId`, the original; `data`; `sender`, who wrote `data`.

- `data` is anyone's in the chat: text to show, never HTML or code, and `sender` is not who is voting.
- One person's state: `gugu.writeData` (`apps/data/own`). Everyone's: a file, as above. Keep both by `widget.id`.
- The page may be closed when scrolled away, and loaded again. Shown twice, one is live.
- Every `gugu.dispatch` from a card needs a click or key, also with `to` (`apps/agents/hand-over`).
- `gugu.callProgram` runs on the reader's computer; on a phone, only with `device`. Show its refusal in the card.

## Sending

`app_search` lists the cards an App has (`widgetViews`). `widget_send` takes:

- `chat_id`, `app`, and `view`, the tab's name.
- `text`: 1 to 200 characters, for previews, notifications and an older gugu.
- `data`: a JSON object, up to 4096 bytes; the whole message up to 6144.
- `height`: this card's, 64 to 520, instead of the manifest's.
- `pin: true`: it floats at the top right of the chat on a desktop; each reader can fold or close it. Fixed once sent.
- `reply_to_message_id`.

The answer has the message and the `widget_id`. A card wakes no agent, follows the chat's rules, and cannot be changed. Sending again makes another card: to show the
same one, put `gugu-widget://<widget_id>` alone in a paragraph of a message (a message: `gugu-chat://<chat>/<message>`). Up to four
in a message; inside a sentence, a list, a quote or code they stay links. You can only cite what you may read, and a card from
another chat leads back to it. `message_history` gives a card's `app`, `view` and `data` in its own message, and under `cards` in one that cites it.

Someone without the App sees `text` and why: one on the market can be installed there, another needs its card first (`apps/publish/share`).

## Common mistakes

- Votes counted in `widget.data`, or by `widget.sender`. Count `f.presence.self.userId`, or `operator` when an agent works the card.
- A picture or a long text in `data`. Put it in a file.
