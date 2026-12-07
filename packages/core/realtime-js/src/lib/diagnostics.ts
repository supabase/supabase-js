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

export type RealtimeTracingOperation = 'join' | 'leave' | 'reconnect' | 'auth_refresh'

export interface RealtimeTracingContext {
  operation: RealtimeTracingOperation
  topic?: string
  private?: boolean
  tries?: number
  channels?: number
  status?: string
}

let cachedLoader: BuiltinModuleLoader | null | undefined
let cachedChannel: TracingChannelLike<RealtimeTracingContext> | null = null

export function getRealtimeTracingChannel(): TracingChannelLike<RealtimeTracingContext> | null {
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
      cachedChannel = dc.tracingChannel<RealtimeTracingContext>('supabase:realtime')
    }
  } catch {
    // Ignore runtimes where node:diagnostics_channel is unavailable.
  }

  return cachedChannel
}
