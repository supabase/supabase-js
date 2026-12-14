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

export interface FunctionsTracingContext {
  name: string
  region: string
  method: string
  status?: number
}

let cachedLoader: BuiltinModuleLoader | null | undefined
let cachedChannel: TracingChannelLike<FunctionsTracingContext> | null = null

export function getFunctionsTracingChannel(): TracingChannelLike<FunctionsTracingContext> | null {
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
      cachedChannel = dc.tracingChannel<FunctionsTracingContext>('supabase:functions')
    }
  } catch {
    // Ignore runtimes where node:diagnostics_channel is unavailable.
  }

  return cachedChannel
}
