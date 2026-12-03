import { expectType, TypeEqual } from '../types'
import type { UnstableGetResult } from '../../src/index'

// Pinned order-sensitive case: the foreign key a column embed picks follows relationship type
// creation order, which TS 7 does not follow, so tsconfig.ts7.json leaves this file out.

type Row = { id: number }
type Table<R, F extends unknown[] = []> = { Row: R; Insert: {}; Update: {}; Relationships: F }
type FK<N extends string> = {
  foreignKeyName: N
  columns: ['hub_id']
  referencedRelation: 'hub'
  referencedColumns: ['id']
  isOneToOne: false
}
type Schema<T> = { Tables: T; Views: {}; Functions: {} }
type Hub = Table<Row>
type A = Table<{ id: string }, [FK<'a_fk'>]>
type B = Table<Row, [FK<'b_fk'>]>
type C = Table<{ id: boolean }, [FK<'c_fk'>]>
type Small = Schema<{ hub: Hub; b: B; c: C }>
type Big = Schema<{ hub: Hub; a: A; b: B; c: C }>
type Get<S extends Schema<any>, Q extends string> = UnstableGetResult<S, Row, 'hub', [], Q, {}>

expectType<
  TypeEqual<
    Get<Small, 'missing,b_fk(id)'>,
    { error: true } & "column 'missing' does not exist on 'hub'."
  >
>(true)
expectType<TypeEqual<Get<Big, 'hub_id(id)'>, { hub_id: { id: number }[] }>>(true)
