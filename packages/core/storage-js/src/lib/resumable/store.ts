import { StorageError, StorageUnknownError } from '../common/errors'
import type { PendingUpload, ResumableUploadStore } from '../types'

// Never persist request headers, credentials, source bytes or a speculative offset.
export interface UploadRecord extends PendingUpload {
  url: string
  metadata: string
  upsert: boolean
  signed: boolean
}

function memoryStore(): ResumableUploadStore {
  const records = new Map<string, string>()
  return {
    getItem: (key) => records.get(key) ?? null,
    setItem: (key, value) => {
      records.set(key, value)
    },
    removeItem: (key) => {
      records.delete(key)
    },
    getAllKeys: () => [...records.keys()],
  }
}

// Open only for callers using resumable uploads. In private browsing even
// accessing indexedDB may throw. Don't share the memory fallback across clients.
async function defaultStore(): Promise<ResumableUploadStore> {
  if (typeof indexedDB === 'undefined') return memoryStore()
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('supabase-storage-uploads', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('uploads')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => resolve(open.result)
  })
  function transact<T>(
    mode: IDBTransactionMode,
    operation: (store: IDBObjectStore) => IDBRequest<T>
  ) {
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction('uploads', mode)
      const request = operation(tx.objectStore('uploads'))
      tx.oncomplete = () => resolve(request.result)
      tx.onabort = () => reject(tx.error)
    })
  }
  return {
    getItem: async (key) => (await transact('readonly', (store) => store.get(key))) ?? null,
    setItem: async (key, value) => {
      await transact('readwrite', (store) => store.put(value, key))
    },
    removeItem: async (key) => {
      await transact('readwrite', (store) => store.delete(key))
    },
    getAllKeys: async () => (await transact('readonly', (store) => store.getAllKeys())).map(String),
  }
}

export function uploadKey(url: string, bucket: string, id: string) {
  return 'supabase.tus:' + JSON.stringify([url, bucket]) + ':' + id
}

export class UploadRegistry {
  private store?: Promise<ResumableUploadStore>
  readonly active = new Set<string>()

  constructor(private readonly adapter?: ResumableUploadStore) {}

  private async withStore<T>(
    operation: (store: ResumableUploadStore) => T | Promise<T>
  ): Promise<T> {
    try {
      this.store ??= this.adapter
        ? Promise.resolve(this.adapter)
        : defaultStore().catch(memoryStore)
      return await operation(await this.store)
    } catch (error) {
      throw new StorageUnknownError('Could not access the resumable upload store', error)
    }
  }

  async read(key: string): Promise<UploadRecord | null> {
    const value = await this.withStore((store) => store.getItem(key))
    if (value === null) return null
    try {
      const record: UploadRecord = JSON.parse(value)
      if (
        typeof record.url === 'string' &&
        typeof record.bucket === 'string' &&
        typeof record.metadata === 'string' &&
        typeof record.path === 'string' &&
        typeof record.id === 'string' &&
        typeof record.signed === 'boolean' &&
        typeof record.upsert === 'boolean' &&
        Number.isSafeInteger(record.size) &&
        Number.isFinite(record.createdAt)
      ) {
        return record
      }
    } catch {
      // Report malformed JSON the same way as an invalid record.
    }
    throw new StorageError('Invalid resumable upload record')
  }

  save(key: string, record: UploadRecord) {
    return this.withStore((store) => store.setItem(key, JSON.stringify(record)))
  }

  remove(key: string) {
    return this.withStore((store) => store.removeItem(key))
  }

  async list(url: string, bucket: string): Promise<PendingUpload[]> {
    const prefix = uploadKey(url, bucket, '')
    const keys = await this.withStore((store) => store.getAllKeys())
    const records = await Promise.all(
      keys.filter((key) => key.startsWith(prefix)).map((key) => this.read(key))
    )
    return records.flatMap((record) => {
      if (!record || record.bucket !== bucket) return []
      const { id, path, size, createdAt } = record
      return [{ id, bucket, path, size, createdAt }]
    })
  }
}
