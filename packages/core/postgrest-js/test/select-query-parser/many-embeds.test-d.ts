import { PostgrestClient } from '../../src/index'
import { expectType, TypeEqual } from '../types'

// A select with many embedded resources used to run the duplicate-embed check
// again at every node, so its cost grew with the cube of the number of embeds
// and 24 embeds hit "Type instantiation is excessively deep" (#3004).
type Index = `${0 | 1}${0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}` | `2${0 | 1 | 2 | 3}`
type ChildName = `child_${Index}`

type Database = {
  public: {
    Tables: {
      parent: {
        Row: { id: number; name: string }
        Insert: { id?: number; name: string }
        Update: { id?: number; name?: string }
        Relationships: []
      }
    } & {
      [Name in ChildName]: {
        Row: { id: number; parent_id: number }
        Insert: { id?: number; parent_id: number }
        Update: { id?: number; parent_id?: number }
        Relationships: [
          {
            foreignKeyName: `${Name}_parent_id_fkey`
            columns: ['parent_id']
            isOneToOne: false
            referencedRelation: 'parent'
            referencedColumns: ['id']
          },
        ]
      }
    }
    Views: {}
    Functions: {}
  }
}

const postgrest = new PostgrestClient<Database>('http://localhost:54321/rest/v1')
const query = postgrest
  .from('parent')
  .select(
    'id, child_00(id), child_01(id), child_02(id), child_03(id), child_04(id), child_05(id), child_06(id), child_07(id), child_08(id), child_09(id), child_10(id), child_11(id), child_12(id), child_13(id), child_14(id), child_15(id), child_16(id), child_17(id), child_18(id), child_19(id), child_20(id), child_21(id), child_22(id), child_23(id)'
  )
type Result = Exclude<Awaited<typeof query>['data'], null>
type Expected = { [Key in 'id' | ChildName]: Key extends 'id' ? number : { id: number }[] }
expectType<TypeEqual<Result, Expected[]>>(true)
