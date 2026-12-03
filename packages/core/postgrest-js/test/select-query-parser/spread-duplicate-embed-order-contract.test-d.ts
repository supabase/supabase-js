import { expectType, TypeEqual } from '../types'
import { PostgrestClient } from '../../src/index'

// A `x:col1(id), col1(id), x:col2(id)` level behind a spread reports the `x` duplicate, as it does
// without the spread.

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

const e = client
  .from('messages')
  .select('...col1(id), ...col1(messages_col1_fkey(x:col1(id), col1(id), x:col2(id)))')
expectType<TypeEqual<Data<typeof e>, { id: number; messages_col1_fkey: Duplicate[] }[]>>(true)
