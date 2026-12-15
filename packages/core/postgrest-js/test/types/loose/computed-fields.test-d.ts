import type { MergeDeep } from 'type-fest'
import type { PostgrestClient } from '../../../src/index'
import type { Data, Equal, Expect } from '../helpers'

// `*` leaves out the relation's computed fields (PostgREST does), under the loose policy that reads the client's own
// Database. A computed field is one the relation declares in `ComputedFields`; types generated before that existed
// declare none, and it is inferred from the functions taking the relation's row. (Ported from the consumer cases of the
// v2 type tests; an embed's `*` and computed relationships are planned from the schema, which these Databases have no
// generated entries for, so they are not covered here.)

// Types generated before relations declared `ComputedFields`: the computed fields are
// inferred from the functions taking the relation's row.
type InferredDatabase = {
  public: {
    Tables: {
      todos: {
        Row: {
          id: number
          title: string
          counter: number
          flag: boolean
          pair: string | null
          blurb: string | null
          blurb_named: string | null
          blurb_varchar: string | null
        }
        Insert: {
          id?: number
          title: string
          counter?: number
          flag?: boolean
          pair?: string | null
        }
        Update: {
          id?: number
          title?: string
          counter?: number
          flag?: boolean
          pair?: string | null
        }
        Relationships: []
      }
    }
    Views: {
      todos_view: {
        Row: {
          id: number | null
          title: string | null
          blurb_varchar: string | null
        }
        Relationships: []
      }
    }
    Functions: {
      // Unnamed parameter
      blurb: {
        Args: { '': InferredDatabase['public']['Tables']['todos']['Row'] }
        Returns: string
      }
      // Named parameter
      blurb_named: {
        Args: { todo_row: InferredDatabase['public']['Tables']['todos']['Row'] }
        Returns: string
      }
      // Overloaded: the same computed field on a table and on a view
      blurb_varchar:
        | {
            Args: { '': InferredDatabase['public']['Tables']['todos']['Row'] }
            Returns: string
          }
        | {
            Args: { todo: InferredDatabase['public']['Views']['todos_view']['Row'] }
            Returns: string
          }
      // Same name as a column, but not a computed field: no argument, in both spellings
      counter:
        | { Args: never; Returns: number }
        | { Args: Record<PropertyKey, never>; Returns: number }
      // Same name as a column, but not a computed field: an optional scalar argument
      flag: { Args: { ''?: string }; Returns: boolean }
      // Same name as a column, but not a computed field: the row plus another argument
      pair: {
        Args: { todo_row: InferredDatabase['public']['Tables']['todos']['Row']; suffix: string }
        Returns: string
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

// the client types of the two databases: none of them is the planned one
declare const inferred: PostgrestClient<InferredDatabase>

// Inferred: `*` leaves the computed fields out and keeps same-named columns
const i1 = inferred.from('todos').select('*')
type _i1 = Expect<
  Equal<
    Data<typeof i1>,
    { id: number; title: string; counter: number; flag: boolean; pair: string | null }[]
  >
>
const i1b = inferred.from('todos').select()
type _i1b = Expect<Equal<Data<typeof i1b>, Data<typeof i1>>>

// Inferred: `*` on the view leaves the overloaded computed field out
const i2 = inferred.from('todos_view').select('*')
type _i2 = Expect<Equal<Data<typeof i2>, { id: number | null; title: string | null }[]>>

// Inferred: a computed field selected by name keeps its `Row` type
const i3 = inferred.from('todos').select('title, blurb_named')
type _i3 = Expect<Equal<Data<typeof i3>, { title: string; blurb_named: string | null }[]>>

// Inferred: a mutation's `*` leaves them out too
const i4 = inferred.from('todos').insert({ title: 'x' }).select('*')
type _i4 = Expect<Equal<Data<typeof i4>, Data<typeof i1>>>

// Inferred: overriding a column's type keeps the computed fields, as the row is matched on
// its keys against the generated `Row` the function argument references
type OverriddenInferred = MergeDeep<
  InferredDatabase,
  { public: { Tables: { todos: { Row: { title: 'chores' | 'work' } } } } }
>
declare const overriddenInferred: PostgrestClient<OverriddenInferred>
const i5 = overriddenInferred.from('todos').select('*')
type _i5 = Expect<
  Equal<
    Data<typeof i5>,
    { id: number; title: 'chores' | 'work'; counter: number; flag: boolean; pair: string | null }[]
  >
>

// Types that declare `ComputedFields` next to `Row`, as the generator emits them.
type DeclaredDatabase = {
  public: {
    Tables: {
      channels: {
        Row: {
          id: number
          slug: string | null
          label: string | null
          get_messages: { id: number; message: string | null } | null
        }
        Insert: {
          id?: number
          slug?: string | null
        }
        Update: {
          id?: number
          slug?: string | null
        }
        Relationships: []
        ComputedFields: 'label' | 'get_messages'
      }
      messages: {
        Row: {
          id: number
          channel_id: number
          message: string | null
        }
        Insert: {
          id?: number
          channel_id: number
          message?: string | null
        }
        Update: {
          id?: number
          channel_id?: number
          message?: string | null
        }
        Relationships: [
          {
            foreignKeyName: 'messages_channel_id_fkey'
            columns: ['channel_id']
            isOneToOne: false
            referencedRelation: 'channels'
            referencedColumns: ['id']
          },
        ]
        ComputedFields: never
      }
      // A real column with the same name as a function taking the row: PostgREST resolves
      // the name to the column, so the generator declares no computed field.
      settings: {
        Row: {
          id: number
          label: string
        }
        Insert: {
          id?: number
          label: string
        }
        Update: {
          id?: number
          label?: string
        }
        Relationships: []
        ComputedFields: never
      }
      // Hand-written types may declare `ComputedFields` as optional, and with no function
      // to infer it from, only the declaration marks `summary` as a computed field.
      notes: {
        Row: {
          id: number
          summary: string | null
        }
        Insert: {
          id?: number
        }
        Update: {
          id?: number
        }
        Relationships: []
        ComputedFields?: 'summary'
      }
    }
    Views: {
      channels_view: {
        Row: {
          id: number | null
          label: string | null
        }
        Relationships: []
        ComputedFields: 'label'
      }
    }
    Functions: {
      label:
        | {
            Args: { channel_row: DeclaredDatabase['public']['Tables']['channels']['Row'] }
            Returns: string
          }
        | {
            Args: { '': DeclaredDatabase['public']['Tables']['settings']['Row'] }
            Returns: string
          }
        | {
            Args: { view_row: DeclaredDatabase['public']['Views']['channels_view']['Row'] }
            Returns: string
          }
      get_messages: {
        Args: { channel_row: DeclaredDatabase['public']['Tables']['channels']['Row'] }
        Returns: { id: number; message: string | null }[]
        SetofOptions: {
          from: 'channels'
          to: 'messages'
          isOneToOne: false
          isSetofReturn: true
        }
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

declare const declared: PostgrestClient<DeclaredDatabase>

// Declared: `*` returns the columns only
const d1 = declared.from('channels').select('*')
type _d1 = Expect<Equal<Data<typeof d1>, { id: number; slug: string | null }[]>>

// Declared: an optional `ComputedFields` is used as is
const d2 = declared.from('notes').select('*')
type _d2 = Expect<Equal<Data<typeof d2>, { id: number }[]>>

// Declared: `ComputedFields: never` resolves `*` to `Row` itself
const d3 = declared.from('messages').select('*')
type _d3 = Expect<Equal<Data<typeof d3>, DeclaredDatabase['public']['Tables']['messages']['Row'][]>>

// Declared: a column with the same name as a function taking the row stays in `*`
const d4 = declared.from('settings').select('*')
type _d4 = Expect<Equal<Data<typeof d4>, { id: number; label: string }[]>>

// Declared: `*` on a view leaves its computed field out
const d5 = declared.from('channels_view').select('*')
type _d5 = Expect<Equal<Data<typeof d5>, { id: number | null }[]>>

// Declared: computed fields selected by name keep their `Row` type
const d6 = declared.from('channels').select('slug, label, get_messages')
type _d6 = Expect<
  Equal<
    Data<typeof d6>,
    {
      slug: string | null
      label: string | null
      get_messages: { id: number; message: string | null } | null
    }[]
  >
>

// Declared: an overridden `Row` keeps the declared computed fields, which inference from
// `Functions` would lose since `Args` still references the generated `Row`
type OverriddenDeclared = MergeDeep<
  DeclaredDatabase,
  { public: { Tables: { channels: { Row: { slug: 'general' | 'random' | null } } } } }
>
declare const overriddenDeclared: PostgrestClient<OverriddenDeclared>
const d7 = overriddenDeclared.from('channels').select('*')
type _d7 = Expect<Equal<Data<typeof d7>, { id: number; slug: 'general' | 'random' | null }[]>>
