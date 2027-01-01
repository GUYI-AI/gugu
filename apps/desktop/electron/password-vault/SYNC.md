# Password vault sync (end-to-end encrypted) — #2481

Decided 2026-11-11: the cloud holds only ciphertext; a new device is approved once on a device that already has the
key; removing a device rotates the key. Afternoon revision: an optional recovery code; it works only with the account
signed in **and** the code typed in. Evening revision (owner: 「用户不用主动感知」): approval happens when a device signs in,
not on a settings page; the recovery code lives in 设置 → 账户.

## What the person sees

- No passwords anywhere: no vault, nothing to approve. The device that keeps the first entry creates the vault.
- A device signs in while the account has passwords: devices that have them pop 「允许「X」用你的密码吗？」 with the
  6 digits and 允许 / 不是我 (plus a system notification when the window is in the background). The new device shows the
  same digits in a corner card that blocks nothing. Either can be put aside; the notification list brings it back.
- The code is opened on the machine the person is at: at once where they used it in the last 30 s, after 8 s where the
  screen is merely unlocked, never where it is locked. An active machine takes over a request opened elsewhere (it drops
  it; the device asks again with a fresh round).
- 不是我 sticks: the request stays refused for that device key and does not come back by itself; the refused device
  offers 重新申请 (a new key, a new request) in case it was a slip.
- Removing a device is 设置 → 设备; the deleted row marks the vault for re-keying, and the next full device re-keys.
- A reinstalled device (its key gone) simply asks again; the vault is re-keyed because the old key may still exist.

## Keys

- **Vault key** `VK` (32 random bytes) per `epoch`. Only devices with full scope hold it.
- **Item key** `IK` per credential. `wrapped = AES-256-GCM(VK, IK, aad = item-key|owner|item|epoch)`.
- **Item ciphertext** `AES-256-GCM(IK, json, aad = item|owner|item|version)`. The JSON holds origin, account, password,
  named fields and the grant list; the cloud sees only id, version, epoch and timestamps.
- **Device key** one Ed25519 key (its 32-byte seed; libsodium-wrappers). It signs membership; sealed shares reach it
  through the X25519 key derived from it. The seed never leaves the device; the platform key protector stores it.
- **Shares** `crypto_box_seal(VK‖epoch, device_pk)` for full-scope devices; `crypto_box_seal(IK, device_pk)` per granted
  item for limited-scope devices (servers, Windows, Linux — pending owner decision 2).

## Joining: commit–reveal short code

A server that can swap the new device's public key could grind key pairs until a 6-digit code matches, so the code is
not derived from the key alone (Bluetooth numeric-comparison shape):

1. New device `N` registers `pk_N` and `commit = SHA-256(pk_N‖nonce_N)` (status `pending`).
2. Approver `A` records the `pk_N` and `commit` it sees, then posts `nonce_A` (once per request).
3. `N` records `nonce_A`, then reveals `nonce_N`. `A` checks `nonce_N` against the commitment it recorded.
4. Both show `code = SHA-256("code"‖pk_N‖nonce_N‖nonce_A‖pk_A) mod 10^6` (so `N` also knows who vouches for it). The person compares and taps 允许 on
   `A`, which seals `VK` to `pk_N`. A mismatch is refused on `A`; nothing is sealed.

Both sides compute the code only from what they recorded before their own nonce went out: were `A` to read the
commitment later, or `N` to take whatever `nonce_A` the cloud shows after `nonce_N` is out, the cloud could choose the
other half after seeing ours and make the codes agree on its own key. Anything else than the recorded round starts a new
round with fresh nonces. Each attempt then matches with probability 10⁻⁶ and needs a visible request. Servers added through SSH skip the code: the desktop reads `pk` over SSH and seals directly.

## Cloud (identity schema, gugu-backend)

`password_vault_heads` (epoch, revision) · `password_vault_devices` (device, pk, commit, nonces, scope, status) ·
`password_vault_shares` · `password_vault_items` (id, version, epoch, wrapped key, ciphertext, tombstone, revision) ·
`password_vault_log` (signed membership entries, numbered without gaps; each lands in the same transaction as its change).
Tables are closed to API roles; owner-checked `SECURITY DEFINER` RPCs only. Saves carry `expected_version`; a mismatch
is refused (`PT409`) and the client pulls before the person retries. Every write (each joining step included) bumps the
head revision; clients poll it every 5 s (3 s while a code is on screen) and fetch what changed since their revision.

## Local

The existing local vault stays the working copy that Agents use (offline reads and logins keep working). Writes go to
the cloud first and are applied locally only after the RPC succeeds; offline devices cannot edit. A pull applies remote
items through the same revocation path as a local edit, so in-flight uses of a changed credential are invalidated.
**First merge.** First sync on a device with an existing local vault uploads it. Where the cloud has the same origin + account
(no account counts as one) with the same values (password, whether the account is secret, fields by name, value and secrecy),
the two become one: the cloud's, plus the sites and Agents only the local one has; an Agent in both keeps the cloud's level.
Any other value, or more sites or Agents together than an entry may have: both stay. If they are called alike, the local one
gets 「（来自 X）」 / " (from X)" at its name, X being this computer, and (2) after it if that is taken too. The cloud is written first,
the local vault after it; cut off in between, the next merge pulls the entry by its id, so it is named once.
What a device knows of the cloud (item versions, revision) holds for one `vault.json`, named in `synced-vault` beside the
sync state by the digest of its ciphertext. When another one is opened (an older copy was put back, its files were removed,
an older Gugu wrote it), everything is pulled and merged again: the cloud wins where both have an item, a deleted one stays
deleted, one only this device has is uploaded. Until that is done edits are refused (`SYNCING`); reads and uses go on.
Where `vault.json` is gone from a device that is a member, the pull first makes an empty vault and then fills it from the
start. Only after the cloud answered and everything in it opened: while it cannot be reached the person reads that the
passwords come back once it can (`DATA_MISSING_SYNCED`), and it is tried again every 15 seconds beside the change hints.
Where it answers and they do not open (an answer this version does not know, no key for this device yet), the person reads
just that (`DATA_MISSING_UNOPENED`) and can try again; the next hint does too. Where the system's key store does not open the
device key of a member, the cloud cannot be asked, and the person reads that (`SYSTEM_STORAGE_UNAVAILABLE`). Nothing is given up for it, neither the
device key nor the membership: it may be the only one that opens them. A device that was removed, or whose cloud vault is
gone, is told what one that never synced is (`DATA_MISSING`), and may start empty.
An answer that there is no vault is believed only for as long as it is the last one: it can be wrong. The device keeps its
membership and goes on with it when the vault is there again; what was saved here meanwhile is merged into it. A device that
has passwords makes a new vault then, and gives its old membership up only once the cloud took that one (it refuses a second).
Where the answer to that was lost, the device knows the new vault by the log entry it wrote for it (`pending`).

## A key that does not open any more

The system's key store was reset, or the files were copied from another computer: neither the device key nor the key of
`vault.json` opens again. A record of the sync that cannot be read (`sync-device.json`) counts the same; ❌ a new key made
for it without a word. A key store can also fail for a while, so nothing is offered before the key failed three times, over
ten minutes and across a restart (`key-tries.ts`; `device-key-tries.json` and `vault-key-tries.json` beside the sync state).
A key store that is not there at all does not count.
Then the cloud is asked who else there is (`sync-way.ts`). No answer, or one this version does not know: only 「重试」.

- Another computer that has them: 「重新申请加入」, a new key and a new request.
- Only a recovery code: the code is asked for. The old key is given up only once the cloud took the code.
- This device's key is fine, only the files are not: 「从云端恢复」.
- Neither: 「全部重来」. It deletes the vault in the cloud and begins a new one. The passwords here stay and are uploaded where
  they open; else this computer starts empty. A device that waits for approval while nobody is left to give it is offered
  the same, without the three tries: its key is fine.
- The cloud has none: start with no passwords. A device key that opens is kept with its membership, for that answer can be wrong.

Only the settings page can ask for it. The cloud is asked once more before anything is touched, and refuses a reset itself
while a device is approved or a recovery code exists. A new key is wrapped and opened once before anything is given up for
it. Stopped in between, the next pull finds one of the states above and offers the rest.

**The files that did not open** are never deleted. They are in `sync/<account>/set-aside-<time>/` under
`private/password-vault/v1`: `passwords/` is the former `<account>` folder, `sync-device.json` and `synced-vault` are the
former ones of `sync/<account>/`. Closing the account erases them with the rest. To go back to them, once the key store
opens the old key again: quit Gugu, move the present `<account>` folder and those two files somewhere else, put these in
their places, start Gugu. What was saved in between is only in the files moved away, and in the cloud where it synced.
After 「全部重来」 the old device is not a member of the vault that is there now: it asks to be let in, and merges.

**Known limits.** A recovery code that exists but is lost, with no other computer, still leaves no way out: the cloud refuses
the reset. The cloud knows a computer by its device id, whatever profiles of Gugu are on it.

## Recovery code

A device on paper: 25 Crockford base32 symbols (~125 bits, not chosen by the person). `seed = H("recovery-seed", code)`
gives a key pair the vault key is sealed to (it also vouches for the entry that set it, and signs the one using it up); `proof = H("recovery-proof", code)`, and the cloud keeps only
`SHA-256(proof)`. A device with the account and the proof receives the sealed key, joins as a full member, and the code
is used up; a new one is issued and shown once. Re-keying re-seals to it; replacing or removing it re-keys, so an old
code opens nothing. Reset is refused while a code exists. Offered once after the first saved password (skippable); kept
in 设置 → 账户; 「用恢复码」 sits in the new device's corner card.

## Removing a device

The removing device generates `VK'` (epoch+1), new item keys, re-encrypts every item and re-seals shares for the devices
that remain, in one RPC that also revokes the device. A removed device keeps whatever it already decrypted; it cannot
read anything written afterwards.

## Signed membership

Every change of who holds `VK` (create, approve, re-key, recovery code set / replaced / used) appends an entry: owner,
seq, epoch, `H(VK)`, the members with their keys and scope, the recovery key, the signer. A device accepts entry n only
when a full member of entry n−1 (or its recovery key, which the entry then drops) signed it, and `H(VK)` changes only
with the epoch. It starts trusting from an entry it wrote itself (creating the vault, recovering), from one its approver
signed listing it (the key pinned with the code), or, holding only the recovery code, from the entry the code vouched
for. Then: a `VK` whose hash is not the signed one is refused; a re-key seals only to signed members the cloud still
lists under the same key; the recovery key comes from the log, not the cloud. A broken chain stops sync on that device
(its local vault keeps working). Leaving the vault drops trust; joining again starts from the new approval.

## Not defended

A compromised server can withhold or roll back ciphertext and log entries (availability; a recovering device trusts
the newest entry the code vouched for), and can see item counts and timing. It cannot add a device or a key of its
own. Root on a device that holds a key can read what that device can read. A passive leak of the database reads nothing.
