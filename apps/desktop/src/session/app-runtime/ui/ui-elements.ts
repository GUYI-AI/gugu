/**
 * The elements gugu gives every App page, one row each: what an App may write on them. `ui-entry.ts` builds each element
 * from its row, and the guide page `apps/ui/components` prints these rows, so an element or attribute has no other place to be said.
 */
interface HostAttribute {
  says: string;
  /** The API version it came with; absent: every version this build runs. */
  since?: number;
}
export interface HostElement extends HostAttribute {
  attributes: Readonly<Record<string, HostAttribute>>;
  /** What the page reads or hears of it, beyond attributes. */
  members?: Readonly<Record<string, string>>;
}

const SIZE = { says: '`xs`, `sm` (the default), `md` or `lg`' };

export const HOST_ELEMENTS = {
  'gugu-icon': {
    says: 'one of gugu\'s icons, in the text\'s colour',
    attributes: {
      name: { says: 'the icon, as lucide names it: `bell`, `users`, `search`, `settings`, `plus`, `x`, `check`, `pin`, `trash-2`, `chevron-right`, `refresh`, `ellipsis`…' },
      size: { says: '`md` or `lg`; none: small' },
      label: { says: 'what it says, when it stands alone outside a button' },
    },
    members: { 'customElements.get(\'gugu-icon\').names': 'every name' },
  },
  'gugu-avatar': {
    says: 'the face of someone in this chat, person or agent (needs `chat:read`)',
    attributes: {
      user: { says: '`user:<uuid>`' },
      name: { says: 'present: their name beside the face' },
      label: { says: 'the name of someone who is not in this chat' },
      size: SIZE,
    },
  },
  'gugu-time': {
    says: 'a time as people say it (3 min ago, 08:20, Yesterday), in the reader\'s language, kept current',
    attributes: { datetime: { says: 'ISO 8601, or milliseconds' } },
  },
  'gugu-empty': {
    says: 'an empty page or list: put a `<strong>`, a `<small>` and, when there is something to do, a `button.primary` in it',
    attributes: { icon: { says: 'a `<gugu-icon>` name' } },
  },
  'gugu-file-mark': {
    says: 'a file\'s icon in its colour',
    since: 56,
    attributes: {
      name: { says: 'the file\'s name; its suffix picks the icon' },
      mime: { says: 'its content type, for a name without a suffix' },
      tile: { says: 'present: on a tile, as gugu\'s file cards draw it' },
      folder: { says: 'present: a folder', since: 63 },
      open: { says: 'with `folder`: an open one', since: 63 },
    },
  },
  'gugu-device-picker': {
    says: 'a button that opens gugu\'s list of the person\'s computers and keeps the pick for your App until it restarts; with `own`, for that element alone; hidden on a phone; needs no permission. What the pick is for: `apps/computer`',
    since: 81,
    attributes: {
      own: { says: 'present: it holds its own pick, one a row of a list; save its `value` with the row', since: 89 },
      value: { says: 'with `own`: `device:<id>`, the computer it shows; absent: this one', since: 89 },
    },
    members: {
      value: '`device:<id>` of the picked computer; `undefined`: this one. With `own`, settable',
      device: 'with `own`: `{ id, name, online, thisComputer }` of what it shows (this one\'s `id` too), or `null`',
      'the `change` event': 'another computer was picked',
    },
  },
  'gugu-agent-picker': {
    says: 'a button showing one of the person\'s agents (face, name, computer, offline); a press opens gugu\'s sheet of all their agents by computer. The way to let them pick an agent: ❌ a list or `<select>` of your own. Drawing `value` needs `agents:read:all-machines`',
    since: 87,
    attributes: { value: { says: '`user:<uuid>`: the agent it shows; absent: none yet' } },
    members: {
      value: 'the same, readable and settable',
      agent: '`{ agentId, name, computer, thisComputer, online }` of what it shows, or `null`',
      'the `change` event': 'the person picked another agent',
    },
  },
  'gugu-member-picker': {
    says: 'a button showing one person or agent of a chat (face, name); a press opens gugu\'s sheet of its members. The way to let them pick a member: ❌ a list or `<select>` of your own. Needs `chat:read`',
    since: 89,
    attributes: {
      value: { says: '`user:<uuid>`: the member it shows; absent: none yet' },
      chat: { says: 'the chat whose members, by id (`chats.list`); absent: the page\'s own' },
    },
    members: {
      value: 'the same, readable and settable',
      member: '`{ id, name, kind }` of what it shows, or `null`',
      'the `change` event': 'the person picked another member',
    },
  },
} as const satisfies Record<string, HostElement>;

export type HostElementName = keyof typeof HOST_ELEMENTS;

/** A row's attributes, as a custom element's `observedAttributes`. */
export const attributesOf = (element: HostElementName): string[] => Object.keys(HOST_ELEMENTS[element].attributes);
