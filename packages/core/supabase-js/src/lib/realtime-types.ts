import type {
  RealtimeChannel,
  RealtimePostgresChangesFilter,
  RealtimePostgresChangesPayload,
  RealtimePostgresDeletePayload,
  RealtimePostgresInsertPayload,
  RealtimePostgresUpdatePayload,
  REALTIME_POSTGRES_CHANGES_LISTEN_EVENT,
} from '@supabase/realtime-js'

type IsAny<T> = 0 extends 1 & T ? true : false

type AnyRow = { [key: string]: any }

type PostgresChangesEvent = `${REALTIME_POSTGRES_CHANGES_LISTEN_EVENT}`

/** Schema names of a generated `Database` type that have tables. */
type SchemaNameWithTables<Database> = {
  [K in keyof Database & string]: Database[K] extends { Tables: object } ? K : never
}[keyof Database & string]

/** Table names of `Schema` in a generated `Database` type. */
type TableName<Database, Schema> = Schema extends keyof Database
  ? Database[Schema] extends { Tables: infer Tables }
    ? keyof Tables & string
    : never
  : never

/** Row type of `Table` in `Schema`. Without a table, the union of every row in the schema. */
type RowOf<Database, Schema, Table> = Schema extends keyof Database
  ? Database[Schema] extends { Tables: infer Tables }
    ? Table extends keyof Tables
      ? Tables[Table] extends { Row: infer Row }
        ? Row extends AnyRow
          ? Row
          : AnyRow
        : AnyRow
      : AnyRow
    : AnyRow
  : AnyRow

/** Payload of a `postgres_changes` listener for `Event`. */
type PostgresChangesPayloadFor<
  Event extends PostgresChangesEvent,
  Row extends AnyRow,
> = Event extends `${REALTIME_POSTGRES_CHANGES_LISTEN_EVENT.INSERT}`
  ? RealtimePostgresInsertPayload<Row>
  : Event extends `${REALTIME_POSTGRES_CHANGES_LISTEN_EVENT.UPDATE}`
    ? RealtimePostgresUpdatePayload<Row>
    : Event extends `${REALTIME_POSTGRES_CHANGES_LISTEN_EVENT.DELETE}`
      ? RealtimePostgresDeletePayload<Row>
      : RealtimePostgresChangesPayload<Row>

/**
 * A `postgres_changes` listener that reads the row type from the client's `Database` type,
 * using the `schema` and `table` of the filter. Filters with `select` are not covered.
 */
interface TypedPostgresChangesListener<Database> {
  on<
    Schema extends SchemaNameWithTables<Database>,
    Table extends TableName<Database, Schema>,
    Event extends PostgresChangesEvent,
  >(
    type: 'postgres_changes',
    // A filter with `select` delivers only the listed columns, so it is left to the
    // untyped overloads instead of being typed as a complete row.
    filter: RealtimePostgresChangesFilter<Event> & {
      schema: Schema
      table?: Table
      select?: undefined
    },
    callback: (payload: PostgresChangesPayloadFor<Event, RowOf<Database, Schema, Table>>) => void
  ): this
}

/**
 * The channel returned by `SupabaseClient.channel()`. For a client created with a generated
 * `Database` type, `postgres_changes` listeners infer their payload from the filter, and every
 * other `on()` overload of {@link RealtimeChannel} still applies, including an explicit
 * `on<Row>('postgres_changes', ...)`. For an untyped client it is a plain `RealtimeChannel`.
 */
export type SupabaseRealtimeChannel<Database> =
  IsAny<Database> extends true
    ? RealtimeChannel
    : TypedPostgresChangesListener<Database> & RealtimeChannel
