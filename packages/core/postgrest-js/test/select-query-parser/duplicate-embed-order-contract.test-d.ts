import { expectType, TypeEqual } from '../types'
import type { UnstableGetResult } from '../../src/index'
import type { SelectQueryError } from '../../src/select-query-parser/utils'

// The duplicate-embed check reports `x:col1(id), x:col2(id)` wherever `col1(id)` sits and whatever
// was parsed before (keep this order and file).

type FK<N extends string, C extends string> = {
  foreignKeyName: N
  columns: [C]
  isOneToOne: false
  referencedRelation: 'users'
  referencedColumns: ['id']
}
type Messages = {
  Row: { id: number; col1: number; col2: number }
  Insert: {}
  Update: {}
  Relationships: [FK<'messages_col1_fkey', 'col1'>, FK<'messages_col2_fkey', 'col2'>]
}
type Schema = {
  Tables: {
    users: { Row: { id: number }; Insert: {}; Update: {}; Relationships: [] }
    messages: Messages
  }
  Views: {}
  Functions: {}
}
type Get<Q extends string> = UnstableGetResult<
  Schema,
  Messages['Row'],
  'messages',
  Messages['Relationships'],
  Q,
  {}
>
type Duplicate = {
  x: SelectQueryError<'table "messages" specified more than once use hinting for desambiguation'>
}

expectType<TypeEqual<Get<'x:col1(id), x:col2(id)'>, Duplicate>>(true)
expectType<TypeEqual<Get<'col1(id), x:col1(id), x:col2(id)'>, Duplicate>>(true)
expectType<TypeEqual<Get<'x:col1(id), col1(id), x:col2(id)'>, Duplicate>>(true)

// A widened `foreignKeyName: string` on col1 makes col2's relation assignable to col1's; the duplicate
// must not depend on which of them comes first or on repeats.
type WideMessages = Omit<Messages, 'Relationships'> & {
  Relationships: [FK<string, 'col1'>, FK<'messages_col2_fkey', 'col2'>]
}
type GetWide<Q extends string> = UnstableGetResult<
  { Tables: Schema['Tables'] & { messages: WideMessages }; Views: {}; Functions: {} },
  WideMessages['Row'],
  'messages',
  WideMessages['Relationships'],
  Q,
  {}
>
type Col2Duplicate = { col2: Duplicate['x'] }

expectType<TypeEqual<GetWide<'x:col1(id), x:col2(id)'>, Duplicate>>(true)
expectType<TypeEqual<GetWide<'x:col2(id), x:col1(id)'>, Duplicate>>(true)
expectType<TypeEqual<GetWide<'x:col2(id), x:col1(id), x:col2(id)'>, Duplicate>>(true)
expectType<TypeEqual<GetWide<'x:col2(id), x:col2(id), x:col1(id)'>, Duplicate>>(true)
expectType<TypeEqual<GetWide<'x:col1(id), x:col2(id), x:col2(id)'>, Duplicate>>(true)
expectType<TypeEqual<GetWide<'col2(id), col2:col1(id)'>, Col2Duplicate>>(true)
expectType<TypeEqual<GetWide<'col2:col1(id), col2(id)'>, Col2Duplicate>>(true)
expectType<TypeEqual<GetWide<'...col2(id), col2:col1(id), col2(id)'>, Col2Duplicate>>(true)
expectType<TypeEqual<GetWide<'...col2(id), col2(id), col2:col1(id)'>, Col2Duplicate>>(true)
expectType<TypeEqual<GetWide<'col2:col1(id), ...col2(id), col2(id)'>, Col2Duplicate>>(true)
expectType<TypeEqual<GetWide<'col2:col1(id), col2(id), ...col2(id)'>, Col2Duplicate>>(true)
expectType<TypeEqual<GetWide<'col2(id), ...col2(id), col2:col1(id)'>, Col2Duplicate>>(true)
expectType<TypeEqual<GetWide<'col2(id), col2:col1(id), ...col2(id)'>, Col2Duplicate>>(true)
