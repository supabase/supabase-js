import { version } from './version'
import type {
  SocketState,
  ChannelState,
  ChannelEvent as PhoenixChannelEvent,
  Transport,
  Vsn,
} from '../phoenix/types'

export type { SocketState, ChannelState, Transport }

export const DEFAULT_VERSION = `realtime-js/${version}`

export const VSN_1_0_0: Vsn = '1.0.0'
export const VSN_2_0_0: Vsn = '2.0.0'
export const DEFAULT_VSN: Vsn = VSN_2_0_0

export const VERSION = version

export const DEFAULT_TIMEOUT = 10000

/** Mirrors the Realtime server's own default for `postgres_changes_options.timeout`. */
export const DEFAULT_POSTGRES_CHANGES_WAIT_TIMEOUT = 15000

/**
 * Headroom added to the join timeout when waiting on postgres_changes, covering the
 * CHANNEL_ERROR_BACKOFF_MS sleep (5s by default) the server takes before rejecting a join.
 */
export const POSTGRES_CHANGES_WAIT_ERROR_GRACE = 10000

/**
 * Join error codes with which the Realtime server tells a client that it is rate limited. The
 * code is the part of the join error's `reason` before the first colon.
 */
export const RATE_LIMIT_JOIN_ERRORS = [
  'ChannelRateLimitReached',
  'ConnectionRateLimitReached',
  'ClientJoinRateLimitReached',
  'DatabaseConnectionRateLimitReached',
]

/** How long a channel waits before it rejoins after one of the {@link RATE_LIMIT_JOIN_ERRORS}. */
export const RATE_LIMIT_REJOIN_DELAY = 30000

export const WS_CLOSE_NORMAL = 1000
export const MAX_PUSH_BUFFER_SIZE = 100

export const SOCKET_STATES = {
  connecting: 0,
  open: 1,
  closing: 2,
  closed: 3,
} as const

export const CHANNEL_STATES = {
  closed: 'closed',
  errored: 'errored',
  joined: 'joined',
  joining: 'joining',
  leaving: 'leaving',
} as const

export type ChannelEvent = PhoenixChannelEvent | 'access_token'

export const CHANNEL_EVENTS = {
  close: 'phx_close',
  error: 'phx_error',
  join: 'phx_join',
  reply: 'phx_reply',
  leave: 'phx_leave',
  access_token: 'access_token',
} as const

export const TRANSPORTS = {
  websocket: 'websocket',
} as const

export type ConnectionState = 'connecting' | 'open' | 'closing' | 'closed' | (string & {})

export const CONNECTION_STATE = {
  connecting: 'connecting',
  open: 'open',
  closing: 'closing',
  closed: 'closed',
} as const
