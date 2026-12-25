/**
 * Connectivity state exposed by {@link ConnectivityStore}.
 */
export type ConnectivityStatus = 'online' | 'offline'

/**
 * Subscription store compatible with React's `useSyncExternalStore`.
 */
export interface ConnectivityStore {
  /**
   * Registers a listener called whenever connectivity state changes.
   * Returns an unsubscribe callback.
   */
  subscribe: (onChange: () => void) => () => void
  /**
   * Returns the current connectivity status (`'online'` or `'offline'`).
   */
  getSnapshot: () => ConnectivityStatus
}

/**
 * Controls how PostgREST, Storage, and Functions HTTP calls handle offline state.
 */
export type OfflineRequestBehavior = 'wait' | 'fail-fast'

/**
 * Options for shared client connectivity detection and offline request handling.
 */
export type ConnectivityOptions =
  | ConnectivityStore
  | {
      /**
       * Custom connectivity store (for example wrapping NetInfo in React Native).
       * Defaults to browser `navigator.onLine` / `online` / `offline` events when available.
       */
      store?: ConnectivityStore
      /**
       * Inline `subscribe` handler when passing a store-shaped object with extra options.
       */
      subscribe?: (onChange: () => void) => () => void
      /**
       * Inline `getSnapshot` handler when passing a store-shaped object with extra options.
       */
      getSnapshot?: () => ConnectivityStatus
      /**
       * Behavior for HTTP requests sent while offline:
       * - `'wait'` (default): Wait until connectivity returns `'online'` (bounded by `AbortSignal`) when an observable source can emit `'online'`.
       * - `'fail-fast'`: Reject immediately with {@link OfflineError}.
       */
      offlineRequests?: OfflineRequestBehavior
    }

/**
 * Error thrown or surfaced when a request is sent offline under `'fail-fast'` mode.
 */
export class OfflineError extends Error {
  readonly isOfflineError = true

  constructor(message = 'Supabase client is offline.') {
    super(message)
    this.name = 'OfflineError'
    Object.setPrototypeOf(this, OfflineError.prototype)
  }
}

/**
 * Returns `true` when an error originated from {@link OfflineError}, including wrapped
 * PostgREST, Storage, and Edge Functions errors.
 */
export function isOfflineError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false
  }
  const candidate = error as {
    name?: unknown
    message?: unknown
    isOfflineError?: unknown
    originalError?: unknown
    context?: unknown
    cause?: unknown
  }
  if (candidate.isOfflineError === true || candidate.name === 'OfflineError') {
    return true
  }
  if (typeof candidate.message === 'string' && candidate.message.startsWith('OfflineError:')) {
    return true
  }
  if (candidate.originalError && isOfflineError(candidate.originalError)) {
    return true
  }
  if (candidate.context && isOfflineError(candidate.context)) {
    return true
  }
  if (candidate.cause && isOfflineError(candidate.cause)) {
    return true
  }
  return false
}

const NETWORK_RECOVERY_PROBE_MS = 5000

export interface ConnectivityManager {
  readonly store: ConnectivityStore
  readonly offlineRequests: OfflineRequestBehavior
  getSnapshot: () => ConnectivityStatus
  isExternalOffline: () => boolean
  canWaitForOnline: () => boolean
  shouldFailFast: () => boolean
  canProbeRecovery: () => boolean
  waitForOnline: (signal?: AbortSignal | null) => Promise<void>
  markNetworkError: () => void
  markOnline: () => void
}

function createAbortError(signal?: AbortSignal | null): Error {
  if (signal && 'reason' in signal && signal.reason instanceof Error) {
    return signal.reason
  }
  if (signal && 'reason' in signal && signal.reason !== undefined) {
    const err = new Error(String(signal.reason))
    err.name = 'AbortError'
    return err
  }
  const err = new Error('The operation was aborted.')
  err.name = 'AbortError'
  return err
}

function extractCustomStore(options?: ConnectivityOptions): ConnectivityStore | undefined {
  if (!options || typeof options !== 'object') {
    return undefined
  }
  if (typeof options.subscribe === 'function' && typeof options.getSnapshot === 'function') {
    const store = options as ConnectivityStore
    return {
      subscribe: (onChange: () => void) => store.subscribe(onChange),
      getSnapshot: () => store.getSnapshot(),
    }
  }
  if ('store' in options && options.store) {
    return options.store
  }
  return undefined
}

function hasBrowserNetworkEvents(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.addEventListener === 'function' &&
    typeof window.removeEventListener === 'function'
  )
}

export function isAbortLikeError(error: unknown, signal?: AbortSignal | null): boolean {
  if (signal?.aborted && error === signal.reason) {
    return true
  }
  if (!error || typeof error !== 'object') {
    return false
  }
  const candidate = error as { name?: unknown; code?: unknown }
  return (
    candidate.name === 'AbortError' ||
    candidate.code === 'ABORT_ERR' ||
    (candidate.name === 'TimeoutError' && Boolean(signal?.aborted))
  )
}

/**
 * Builds the shared connectivity coordinator backing `supabase.connection`,
 * Auth refresh deferral, Realtime reconnect pacing, and HTTP wait/fail-fast handling.
 *
 * @internal
 */
export function createConnectivityManager(options?: ConnectivityOptions): ConnectivityManager {
  const customStore = extractCustomStore(options)
  const offlineRequests: OfflineRequestBehavior =
    options &&
    typeof options === 'object' &&
    'offlineRequests' in options &&
    options.offlineRequests
      ? options.offlineRequests
      : 'wait'

  const listeners = new Set<() => void>()
  let networkFailed = false
  let networkFailedAt = 0
  let windowEventOffline: boolean | null = null
  let externalUnsubscribe: (() => void) | null = null
  let windowListenersAttached = false

  const readExternalSnapshot = (): ConnectivityStatus => {
    if (customStore) {
      return customStore.getSnapshot()
    }
    if (windowEventOffline === true) {
      return 'offline'
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return 'offline'
    }
    return 'online'
  }

  const getSnapshot = (): ConnectivityStatus => {
    if (readExternalSnapshot() === 'offline' || networkFailed) {
      return 'offline'
    }
    return 'online'
  }

  const canWaitForOnline = (): boolean => {
    return (
      readExternalSnapshot() === 'offline' && (Boolean(customStore) || hasBrowserNetworkEvents())
    )
  }

  const claimRecoveryProbe = (): boolean => {
    if (readExternalSnapshot() !== 'online' || !networkFailed) {
      return false
    }
    const now = Date.now()
    if (now - networkFailedAt < NETWORK_RECOVERY_PROBE_MS) {
      return false
    }
    networkFailedAt = now
    return true
  }

  const shouldFailFast = (): boolean => {
    if (getSnapshot() !== 'offline') {
      return false
    }
    return !claimRecoveryProbe()
  }

  const isExternalOffline = (): boolean => {
    return readExternalSnapshot() === 'offline'
  }

  const canProbeRecovery = (): boolean => {
    return readExternalSnapshot() === 'online' && networkFailed
  }

  let lastEmitted: ConnectivityStatus = getSnapshot()

  const emitIfChanged = () => {
    const next = getSnapshot()
    if (next === lastEmitted) {
      return
    }
    lastEmitted = next
    for (const listener of Array.from(listeners)) {
      try {
        listener()
      } catch (error) {
        console.error('@supabase/supabase-js: connectivity listener failed', error)
      }
    }
  }

  const onWindowOnline = () => {
    windowEventOffline = false
    networkFailed = false
    networkFailedAt = 0
    emitIfChanged()
  }

  const onWindowOffline = () => {
    windowEventOffline = true
    emitIfChanged()
  }

  const attachExternalListeners = () => {
    if (!customStore && hasBrowserNetworkEvents()) {
      windowEventOffline =
        typeof navigator !== 'undefined' && navigator.onLine === false ? true : null
      if (!windowListenersAttached) {
        windowListenersAttached = true
        window.addEventListener('online', onWindowOnline)
        window.addEventListener('offline', onWindowOffline)
      }
    }
    lastEmitted = getSnapshot()
    if (customStore && !externalUnsubscribe) {
      externalUnsubscribe = customStore.subscribe(() => {
        if (customStore.getSnapshot() === 'online') {
          networkFailed = false
          networkFailedAt = 0
        }
        emitIfChanged()
      })
    }
  }

  const detachExternalListeners = () => {
    if (externalUnsubscribe) {
      externalUnsubscribe()
      externalUnsubscribe = null
    }
    if (windowListenersAttached && hasBrowserNetworkEvents()) {
      windowListenersAttached = false
      window.removeEventListener('online', onWindowOnline)
      window.removeEventListener('offline', onWindowOffline)
    }
    windowEventOffline = null
  }

  const store: ConnectivityStore = {
    subscribe(onChange: () => void): () => void {
      if (listeners.size === 0) {
        attachExternalListeners()
      }
      listeners.add(onChange)
      return () => {
        listeners.delete(onChange)
        if (listeners.size === 0) {
          detachExternalListeners()
        }
      }
    },
    getSnapshot,
  }

  const waitForOnline = (signal?: AbortSignal | null): Promise<void> => {
    if (getSnapshot() === 'online' || !canWaitForOnline()) {
      return Promise.resolve()
    }
    if (signal?.aborted) {
      return Promise.reject(createAbortError(signal))
    }

    return new Promise<void>((resolve, reject) => {
      let settled = false
      let unsubscribe: (() => void) | null = null

      const cleanup = () => {
        if (unsubscribe) {
          const unsub = unsubscribe
          unsubscribe = null
          unsub()
        }
        if (signal) {
          signal.removeEventListener('abort', onAbort)
        }
      }

      const onAbort = () => {
        if (settled) return
        settled = true
        cleanup()
        reject(createAbortError(signal))
      }

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true })
      }

      unsubscribe = store.subscribe(() => {
        if (settled) return
        if (getSnapshot() === 'online') {
          settled = true
          cleanup()
          resolve()
        }
      })

      if (!settled && getSnapshot() === 'online') {
        settled = true
        cleanup()
        resolve()
      }
    })
  }

  const markNetworkError = () => {
    networkFailedAt = Date.now()
    if (!networkFailed) {
      networkFailed = true
      emitIfChanged()
    }
  }

  const markOnline = () => {
    if (!networkFailed && windowEventOffline !== true) {
      return
    }
    networkFailed = false
    networkFailedAt = 0
    windowEventOffline = false
    emitIfChanged()
  }

  return {
    store,
    offlineRequests,
    getSnapshot,
    isExternalOffline,
    canWaitForOnline,
    shouldFailFast,
    canProbeRecovery,
    waitForOnline,
    markNetworkError,
    markOnline,
  }
}
