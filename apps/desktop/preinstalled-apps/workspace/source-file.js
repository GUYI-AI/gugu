// A file edited as a whole: read once, kept in this page's editor, written back when the person saves. For what is not a live
// document: any code or text file, and Markdown or JSON that cannot be one (on another machine, over a document's size,
// JSON with comments or an array at the top). One meaning with the host's text models (lib/text-model/model-registry.ts):
//
//   - two texts: the buffer (the editor's) and the file as last read; unsaved = they differ.
//   - the file changed: no unsaved edits, the buffer becomes it; unsaved edits, its change merges in beside them, and the
//     buffer stays unsaved until a save writes the merged text. Not an undo step.
//   - saving: refused as `content-changed` (someone else's write since this read), read again, merge, write once more.
//     One save at a time (`saving` while it is on its way); saving again meanwhile is that same save.
//   - gone: the text stays, and a save makes the file again.
//   - edits survive a crash or a quit: a draft, kept while the person types, cleared by a save or by discarding.
//
// Pure, the editor and the file calls handed in: judged in tests/unit/desktop/preinstalledApps/workspaceSourceFile.test.ts.

export const CONFIRM_BYTES = 20 * 1024 * 1024
export const HARD_MAX_BYTES = 100 * 1024 * 1024
/** An edit is in the draft this long after it, however much is typed next: the app can go without the page leaving. */
const DRAFT_DELAY_MS = 500

/** The file's line ending, by majority: lines are kept apart in the document and written back with it. */
function lineEnding(text) {
  const crlf = text.split('\r\n').length - 1
  return crlf > text.split('\n').length - 1 - crlf ? '\r\n' : '\n'
}

const documentText = (text) => text.replace(/\r\n?/g, '\n')

/**
 * @param io one file's calls: `read(maxBytes)` answers `{ content, binary?, truncated?, totalSize? }` or `{ becameDocument: true }`, `write(text)`, and
 *   `draft: { get(), put(text), clear() }` where edits can be kept for after a crash (a chat's files cannot: no draft).
 * @param text `{ mergeThreeWay, diffHunks }`, the platform's.
 * @param onChange told whenever `dirty`, `deleted`, `tooLarge` or `saving` may have changed.
 * @param onError a failed save, the error as it came.
 * @param onDocument the file became something that opens live.
 */
export function sourceFile({ io, text, onChange, onError, onDocument }) {
  let disk = ''
  let diskEol = '\n'
  let readLimit = CONFIRM_BYTES
  let eol = '\n'
  let buffer = null
  let reloading = false
  let draftTimer = null
  let keeping = null
  let refreshing = null
  let refreshAgain = false
  let failedOver = null
  let writing = null
  const self = { dirty: false, deleted: false, tooLarge: null, saving: false }

  const value = () => buffer.text().replaceAll('\n', eol)
  const diskValue = () => disk.replaceAll('\n', diskEol)
  const report = (next) => {
    Object.assign(self, next)
    onChange()
  }
  const setDisk = (content) => {
    disk = documentText(content)
    diskEol = lineEnding(content)
  }
  const cancelDraft = () => {
    clearTimeout(draftTimer)
    draftTimer = null
  }
  const writeDraft = () => {
    cancelDraft()
    if (!io.draft) return
    // Typed back to what the file says: an earlier draft would bring the text back.
    if (!self.dirty) return clearDraft()
    const put = io.draft.put(value()).catch(onError).finally(() => { if (keeping === put) keeping = null })
    keeping = put
  }
  // A long file's draft may take longer to keep than the next edit's wait: one on its way at a time.
  const scheduleDraft = () => {
    draftTimer ??= setTimeout(() => {
      draftTimer = null
      if (keeping) scheduleDraft()
      else writeDraft()
    }, DRAFT_DELAY_MS)
  }
  // After the draft on its way, which would put the text back.
  const clearDraft = () => {
    if (keeping) void keeping.then(() => { if (!self.dirty) return io.draft.clear() }).catch(onError)
    else void io.draft?.clear().catch(onError)
  }
  const replaceBuffer = (next) => {
    const mine = buffer.text()
    if (next === mine) return
    reloading = true
    try {
      buffer.apply(text.diffHunks(mine, next))
    } finally {
      reloading = false
    }
  }

  /** The file says `content` now. */
  function applyDisk(content) {
    const incoming = documentText(content)
    const mine = buffer.text()
    const edited = self.dirty
    const next = !edited || mine === incoming ? incoming : text.mergeThreeWay(disk, mine, incoming)
    replaceBuffer(next)
    setDisk(content)
    report({ dirty: next !== disk })
    // The draft was made against the file as it was: kept as it is, it would undo their change once saved.
    if (edited) scheduleDraft()
  }

  // One read at a time, and one more if the file changed meanwhile: a write shows as two changes (emptied, then filled), and
  // a read of the empty one finishing last must not be what the buffer takes. As the host's text models do (`readDiskInTurn`).
  function refresh() {
    if (refreshing) {
      refreshAgain = true
      return refreshing
    }
    refreshing = (async () => {
      try {
        do {
          refreshAgain = false
          await readDisk()
        } while (refreshAgain)
      } finally {
        refreshing = null
      }
    })()
    return refreshing
  }

  async function readDisk(seenEmpty = false) {
    let read
    try {
      read = await io.read(readLimit)
    } catch (error) {
      // Unreachable is not gone: only the file's own not-found says deleted.
      if (error?.code === 'not-found') report({ deleted: true })
      return
    }
    // Grown past the limit: said, and no half text over the buffer (the next save would make the cut real).
    if (read.truncated) {
      report({ deleted: false, tooLarge: read.totalSize })
      return
    }
    report({ deleted: false, tooLarge: null })
    if (read.binary) return
    if (read.becameDocument) return onDocument()
    // Empty where it was not: most likely caught mid-write, so not taken on one read. Empty twice, it is empty.
    if (read.content === '' && disk !== '' && !seenEmpty) return readDisk(true)
    applyDisk(read.content)
  }

  /** One write at a time: `saving` until it lands; another save or retry meanwhile answers what this one does. */
  function inTurn(write) {
    if (writing) return writing
    report({ saving: true })
    writing = write().finally(() => {
      writing = null
      report({ saving: false })
    })
    return writing
  }

  async function writeBack(merged) {
    const content = value()
    try {
      await io.write(content)
    } catch (error) {
      if (error?.code === 'content-changed' && !merged) {
        await refresh()
        // Their change may be all there was left to write.
        return self.dirty || self.deleted ? writeBack(true) : true
      }
      failedOver = disk
      onError(error)
      return false
    }
    setDisk(content)
    cancelDraft()
    // What was typed while it was being written is still unsaved.
    report({ deleted: false, dirty: value() !== content })
    if (self.dirty) scheduleDraft()
    else clearDraft()
    return true
  }

  return Object.assign(self, {
    /**
     * The first read, and what a crash left of this file: `{ kind: 'text', initial }` for the editor to start with,
     * `{ kind: 'binary' }` or `{ kind: 'too-large', totalSize }`, which show no editor. `first`: a read already made.
     */
    async load(maxBytes = CONFIRM_BYTES, first = null) {
      const read = first ?? (await io.read(maxBytes))
      if (read.binary) return { kind: 'binary' }
      if (read.truncated) return { kind: 'too-large', totalSize: read.totalSize }
      readLimit = maxBytes
      setDisk(read.content)
      eol = diskEol
      const draft = io.draft ? await io.draft.get() : null
      return { kind: 'text', initial: draft === null ? disk : documentText(draft) }
    },

    /** The buffer starts at `initial`: `{ text(): its document, apply(hunks): replaced there, outside its history }`. */
    attach(port) {
      buffer = port
      report({ dirty: value() !== diskValue() })
    },

    /** The person typed. */
    edited() {
      if (reloading) return
      report({ dirty: value() !== diskValue() })
      scheduleDraft()
    },

    /** Something changed the file where it is. */
    refresh,

    /** True once written. False: not saved (`onError` was told), the edits are all still here. */
    save() {
      if (writing) return writing
      if (!self.dirty && !self.deleted) return Promise.resolve(true)
      return inTurn(() => writeBack(false))
    },

    /**
     * The file can be reached again after a save that could not reach it. Taken only if the file is as that save left it:
     * else nothing is written (their change is merged in, for the person to look at), and `onError` says `content-changed`.
     */
    retrySave() {
      return inTurn(async () => {
        await refresh()
        if (self.deleted) return false
        if (disk === failedOver) return self.dirty ? writeBack(true) : true
        if (self.dirty) onError(Object.assign(new Error('The file changed while it could not be reached'), { code: 'content-changed' }))
        return false
      })
    },

    /** The person chose not to keep the edits: the draft goes with them. */
    discard() {
      cancelDraft()
      replaceBuffer(disk)
      report({ dirty: false })
      clearDraft()
    },

    /** The page is going: what is unsaved is on its way to the draft, whatever was left of the wait. */
    flush() {
      if (draftTimer !== null) writeDraft()
    },

    close: cancelDraft,
  })
}

/**
 * Places in the text that stay on their words as it changes, in the shape the Markdown page keeps them (`file.anchor`,
 * `file.resolve`): the live document's come from its CRDT, these from the editor's changes.
 */
export function bufferAnchors() {
  const live = new Set()
  return {
    anchor(at, assoc = 1) {
      const place = { at, assoc }
      live.add(place)
      return place
    },
    resolve: (place) => (live.has(place) ? place.at : null),
    moved(changes) {
      for (const place of live) place.at = changes.mapPos(place.at, place.assoc)
    },
  }
}

/** The start of `text` within `bytes` of UTF-8, up to the end of a line where there is one. */
export function firstBytes(text, bytes) {
  const { read } = new TextEncoder().encodeInto(text, new Uint8Array(bytes))
  if (read === text.length) return text
  const end = text.lastIndexOf('\n', read)
  return text.slice(0, end > 0 ? end : read)
}
