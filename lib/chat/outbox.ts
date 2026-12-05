/**
 * The chat offline outbox (Phase 6): messages composed while
 * the network is gone (or while a send fails mid-flight) wait
 * here and flush when the app comes back online, returns to
 * the foreground, or on a short timer while a thread is open.
 *
 * Storage is IndexedDB when the browser offers it, with an
 * in-memory map as the fallback (older WebViews, privacy
 * modes that refuse IDB). Text entries always queue. Media
 * and voice entries queue only when their blob is under 5 MB,
 * the brief's cap: a bigger file keeps the old behaviour of
 * failing with a toast instead of pretending to queue.
 *
 * Every entry carries the client_id minted when the message
 * was composed. The server upserts on it (migration 117's
 * partial unique index backs this), so flushing an entry
 * whose first attempt secretly landed can never duplicate
 * the message: the stored row comes back instead.
 */

export type OutboxKind = 'text' | 'voice' | 'media'

export interface OutboxEntry {
  clientId: string
  connectionId: string
  kind: OutboxKind
  /** The message body text ('Voice note', 'Photo', or the typed text). */
  body: string
  replyToId?: string | null
  replySnapshot?: { body?: string; media_type?: string | null; sender_id?: string } | null
  /** Disappearing messages (legacy threads only): ISO expiry. */
  expiresAt?: string | null
  /** Media payload for voice and media entries. */
  blob?: Blob | null
  blobType?: string | null
  /** For media entries: the original file name, so the upload
   * helper can still tell a video from a photo. */
  fileName?: string | null
  mediaType?: 'audio' | 'image' | 'video' | null
  durationSeconds?: number | null
  /** Set once the blob has landed in storage, so a retry never
   * uploads the same file twice. */
  uploadedPath?: string | null
  /** Voice notes: the peaks the finalize route computed, kept
   * so a retry sends the same waveform with the message. */
  waveform?: number[] | null
  createdAt: number
}

export const OUTBOX_BLOB_LIMIT = 5 * 1024 * 1024

const DB_NAME = 'intima-chat-outbox'
const STORE = 'entries'

const memory = new Map<string, OutboxEntry>()
let idbBroken = false

function openDb(): Promise<IDBDatabase | null> {
  if (idbBroken || typeof indexedDB === 'undefined') return Promise.resolve(null)
  return new Promise((resolve) => {
    let req: IDBOpenDBRequest
    try {
      req = indexedDB.open(DB_NAME, 1)
    } catch {
      idbBroken = true
      resolve(null)
      return
    }
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'clientId' })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => {
      idbBroken = true
      resolve(null)
    }
    req.onblocked = () => resolve(null)
  })
}

function tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  return openDb().then(
    (db) =>
      new Promise<T | null>((resolve) => {
        if (!db) {
          resolve(null)
          return
        }
        try {
          const t = db.transaction(STORE, mode)
          const req = run(t.objectStore(STORE))
          req.onsuccess = () => resolve(req.result)
          req.onerror = () => resolve(null)
          t.oncomplete = () => db.close()
          t.onerror = () => resolve(null)
        } catch {
          resolve(null)
        }
      }),
  )
}

/** Mint a client_id. crypto.randomUUID is on every iOS 16
 * browser; the fallback keeps older WebViews working. */
export function newClientId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID()
    }
  } catch {
    /* fall through */
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0
    const v = c === 'x' ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
}

/** Queue an entry. Returns false when the entry could not be
 * held (a blob over the cap), so the caller can fall back to
 * the plain failure path instead of losing the message. */
export async function outboxPut(entry: OutboxEntry): Promise<boolean> {
  if (entry.blob && entry.blob.size > OUTBOX_BLOB_LIMIT) return false
  memory.set(entry.clientId, entry)
  const db = await openDb()
  if (db) {
    await tx('readwrite', (s) => s.put(entry))
    db.close()
  }
  return true
}

export async function outboxRemove(clientId: string): Promise<void> {
  memory.delete(clientId)
  const db = await openDb()
  if (db) {
    await tx('readwrite', (s) => s.delete(clientId))
    db.close()
  }
}

/** All queued entries for one thread, oldest first. */
export async function outboxList(connectionId: string): Promise<OutboxEntry[]> {
  const fromDb = await tx<OutboxEntry[]>('readonly', (s) => s.getAll() as IDBRequest<OutboxEntry[]>)
  const all = new Map<string, OutboxEntry>()
  for (const e of fromDb ?? []) all.set(e.clientId, e)
  for (const e of memory.values()) all.set(e.clientId, e)
  return [...all.values()]
    .filter((e) => e.connectionId === connectionId)
    .sort((a, b) => a.createdAt - b.createdAt)
}
