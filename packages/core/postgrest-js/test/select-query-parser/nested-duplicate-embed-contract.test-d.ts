import { expectType, TypeEqual } from '../types'
import { PostgrestClient } from '../../src/index'

// Two embeds aliased to `x` at any nesting depth report the duplicate, as a flat select of the same
// level does.

type FK<N extends string, C extends string, T extends string> = {
  foreignKeyName: N
  columns: [C]
  isOneToOne: false
  referencedRelation: T
  referencedColumns: ['id']
}
type Table<R, F extends unknown[] = []> = { Row: R; Insert: {}; Update: {}; Relationships: F }
type Database = {
  public: {
    Tables: {
      users: Table<{ id: number }>
      rooms: Table<{ id: number }>
      messages: Table<
        { id: number; col1: number; col2: number; col3: number },
        [
          FK<'messages_col1_fkey', 'col1', 'users'>,
          FK<'messages_col2_fkey', 'col2', 'users'>,
          FK<'messages_col3_fkey', 'col3', 'rooms'>,
        ]
      >
    }
    Views: {}
    Functions: {}
    Enums: {}
    CompositeTypes: {}
  }
}
const client = new PostgrestClient<Database>('http://localhost')
type Data<T extends PromiseLike<{ data: unknown }>> = NonNullable<Awaited<T>['data']>
type Duplicate = {
  x: { error: true } & 'table "messages" specified more than once use hinting for desambiguation'
}

const a = client.from('messages').select('col3(messages(id, x:col1(id), x:col2(id)))')
expectType<TypeEqual<Data<typeof a>, { col3: { messages: Duplicate[] } }[]>>(true)
const b = client.from('messages').select('col3(messages(y:col1(id), x:col1(id), x:col2(id)))')
expectType<TypeEqual<Data<typeof b>, { col3: { messages: Duplicate[] } }[]>>(true)
const c = client.from('messages').select('col3(messages(col1(id), x:col1(id), x:col2(id)))')
expectType<TypeEqual<Data<typeof c>, { col3: { messages: Duplicate[] } }[]>>(true)
const d = client.from('messages').select('col3(messages(col3(id), x:col1(id), x:col2(id)))')
expectType<TypeEqual<Data<typeof d>, { col3: { messages: Duplicate[] } }[]>>(true)
const f = client.from('users').select('rooms(messages(col1(id), x:col1(id), x:col2(id)))')
expectType<TypeEqual<Data<typeof f>, { rooms: { messages: Duplicate[] }[] }[]>>(true)
