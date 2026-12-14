type BuiltinModuleLoader = (id: string) => unknown

interface TracingChannelLike<ContextType extends object = Record<string, unknown>> {
  readonly hasSubscribers: boolean
  tracePromise<T>(fn: () => Promise<T>, context?: ContextType, thisArg?: unknown): Promise<T>
}

interface DiagnosticsChannelModule {
  tracingChannel?: <ContextType extends object = Record<string, unknown>>(
    name: string
  ) => TracingChannelLike<ContextType>
}

export interface StorageTracingContext {
  operation: string
  bucket?: string | undefined
  path?: string | undefined
}

const traceMetaStore = new WeakMap<object, StorageTracingContext>()

export function setStorageTraceMeta(target: object, meta: StorageTracingContext): void {
  traceMetaStore.set(target, meta)
}

export function getStorageTraceMeta(target: object): StorageTracingContext | undefined {
  return traceMetaStore.get(target)
}

let cachedLoader: BuiltinModuleLoader | null | undefined
let cachedChannel: TracingChannelLike<StorageTracingContext> | null = null

export function getStorageTracingChannel(): TracingChannelLike<StorageTracingContext> | null {
  const proc =
    typeof globalThis !== 'undefined'
      ? (globalThis as { process?: { getBuiltinModule?: BuiltinModuleLoader } }).process
      : undefined
  const getBuiltinModule =
    proc && typeof proc.getBuiltinModule === 'function' ? proc.getBuiltinModule : null

  if (getBuiltinModule === cachedLoader) {
    return cachedChannel
  }

  cachedLoader = getBuiltinModule
  cachedChannel = null

  if (!getBuiltinModule) {
    return null
  }

  try {
    const dc = getBuiltinModule.call(proc, 'node:diagnostics_channel') as
      | DiagnosticsChannelModule
      | undefined
    if (dc && typeof dc.tracingChannel === 'function') {
      cachedChannel = dc.tracingChannel<StorageTracingContext>('supabase:storage')
    }
  } catch {
    // Ignore runtimes where node:diagnostics_channel is unavailable.
  }

  return cachedChannel
}

export async function traceStorageOperation<T>(
  meta: StorageTracingContext,
  fn: () => Promise<T>
): Promise<T> {
  const tracingChannel = getStorageTracingChannel()
  if (!tracingChannel?.hasSubscribers) {
    return fn()
  }

  const context: StorageTracingContext = {
    operation: meta.operation,
  }
  if (meta.bucket !== undefined) {
    context.bucket = meta.bucket
  }
  if (meta.path !== undefined) {
    context.path = meta.path
  }

  let result!: T
  await tracingChannel.tracePromise(async () => {
    result = await fn()
  }, context)
  return result
}
