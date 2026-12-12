import type { VoiceJournal } from './realtime-transcription'

/** IndexedDB is local to this app profile. No audio is placed in the chat outbox or cloud storage. */
export async function openVoiceJournal(recordingId: string): Promise<VoiceJournal> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('gugu-voice-input', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('audio', { keyPath: 'key' })
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  let closed = false
  const transaction = (write: (store: IDBObjectStore) => void) => new Promise<void>((resolve, reject) => {
    const tx = database.transaction('audio', 'readwrite')
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
    tx.onerror = () => reject(tx.error)
    write(tx.objectStore('audio'))
  })
  return {
    save: (id, audio) => transaction(store => { store.put({ key: `${recordingId}:${id}`, recordingId, audio, updatedAt: Date.now() }) }),
    remove: id => transaction(store => { store.delete(`${recordingId}:${id}`) }),
    clear: async () => {
      if (closed) return
      try {
        await transaction(store => {
          const request = store.openCursor()
          request.onsuccess = () => {
            const cursor = request.result
            if (!cursor) return
            if (cursor.value.recordingId === recordingId) cursor.delete()
            cursor.continue()
          }
        })
      } finally { closed = true; database.close() }
    },
  }
}
