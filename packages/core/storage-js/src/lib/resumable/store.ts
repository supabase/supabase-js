import type { StorageClientOptions } from '../../StorageClient'
import { isStorageError, StorageApiError, StorageUnknownError } from '../common/errors'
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

export function createUploadStore(): ResumableUploadStore {
  let store: Promise<ResumableUploadStore> | undefined
  const open = () => (store ??= defaultStore().catch(memoryStore))
  return {
    getItem: async (key) => (await open()).getItem(key),
    setItem: async (key, value) => (await open()).setItem(key, value),
    removeItem: async (key) => (await open()).removeItem(key),
    getAllKeys: async () => (await open()).getAllKeys(),
  }
}

export class UploadRegistry {
  private readonly store: ResumableUploadStore

  constructor(private readonly options?: StorageClientOptions) {
    this.store = options?.resumableUploadStore ?? createUploadStore()
  }

  async key(url: string, bucket: string, id: string, headers?: Headers) {
    try {
      const scope = await this.options?.resumableUploadScope?.(headers)
      return 'supabase.tus:' + JSON.stringify([url, bucket, scope]) + ':' + id
    } catch (error) {
      // Keep credential conflicts non-retryable, but don't mistake an HTTP
      // error from an account lookup for a response from the upload endpoint.
      if (isStorageError(error) && !(error instanceof StorageApiError)) throw error
      throw new StorageUnknownError('Could not determine the resumable upload account', error)
    }
  }

  private async withStore<T>(
    operation: (store: ResumableUploadStore) => T | Promise<T>
  ): Promise<T> {
    try {
      return await operation(this.store)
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
        record.size >= 0 &&
        Number.isFinite(record.createdAt)
      ) {
        return record
      }
    } catch {
      // A damaged entry should not hide other recoverable uploads.
    }
    return null
  }

  save(key: string, record: UploadRecord) {
    return this.withStore((store) => store.setItem(key, JSON.stringify(record)))
  }

  async remove(key: string) {
    // A cleanup failure must not turn a committed object into a failed upload
    // or obscure the server's error. Reattaching always checks HEAD first.
    try {
      await this.withStore((store) => store.removeItem(key))
    } catch {
      // The local store may have become unavailable during the upload.
    }
  }

  async list(url: string, bucket: string): Promise<PendingUpload[]> {
    const prefix = await this.key(url, bucket, '')
    const keys = (await this.withStore((store) => store.getAllKeys())).filter((key) =>
      key.startsWith(prefix)
    )
    const records = await Promise.all(keys.map((key) => this.read(key)))
    return records.flatMap((record, i) => {
      if (!record || record.bucket !== bucket || keys[i] !== prefix + record.id) return []
      const { id, path, size, createdAt } = record
      return [{ id, bucket, path, size, createdAt }]
    })
  }
}
