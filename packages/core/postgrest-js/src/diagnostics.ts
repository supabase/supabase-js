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

export interface PostgrestTracingContext {
  method: string
  schema?: string
  relation?: string
  rpc?: string
  url: string
  count?: string
  head: boolean
  status?: number
  rows?: number
}

export interface PostgrestTraceMeta {
  relation?: string
  rpc?: string
  head?: boolean
}

const traceMetaStore = new WeakMap<object, PostgrestTraceMeta>()

export function setPostgrestTraceMeta<T extends object>(target: T, meta: PostgrestTraceMeta): T {
  traceMetaStore.set(target, meta)
  return target
}

export function getPostgrestTraceMeta(target: object): PostgrestTraceMeta | undefined {
  return traceMetaStore.get(target)
}

let cachedLoader: BuiltinModuleLoader | null | undefined
let cachedChannel: TracingChannelLike<PostgrestTracingContext> | null = null

export function getPostgrestTracingChannel(): TracingChannelLike<PostgrestTracingContext> | null {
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
      cachedChannel = dc.tracingChannel<PostgrestTracingContext>('supabase:postgrest')
    }
  } catch {
    // Ignore runtimes where node:diagnostics_channel is unavailable.
  }

  return cachedChannel
}

export function extractCountFromPrefer(prefer: string | null): string | undefined {
  if (!prefer) return undefined
  const match = prefer.match(/(?:^|,\s*)count=([^,\s]+)/)
  return match ? match[1] : undefined
}

export function sanitizeUrlForDiagnostics(url: URL | string): string {
  try {
    const parsed = typeof url === 'string' ? new URL(url) : url
    return `${parsed.origin}${parsed.pathname}`
  } catch {
    return typeof url === 'string' ? url.split(/[?#]/)[0] : ''
  }
}

export function inferTargetFromUrl(url: URL): { relation?: string; rpc?: string } {
  const pathname = url.pathname.replace(/\/+$/, '')
  const rpcMatch = pathname.match(/\/rpc\/([^/]+)$/)
  if (rpcMatch) {
    try {
      return { rpc: decodeURIComponent(rpcMatch[1]) }
    } catch {
      return { rpc: rpcMatch[1] }
    }
  }
  const lastSlash = pathname.lastIndexOf('/')
  const segment = lastSlash >= 0 ? pathname.slice(lastSlash + 1) : pathname
  if (segment) {
    try {
      return { relation: decodeURIComponent(segment) }
    } catch {
      return { relation: segment }
    }
  }
  return {}
}
